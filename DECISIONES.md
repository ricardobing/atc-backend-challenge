# Decisiones de diseño

Este documento explica qué se cambió, por qué, qué alternativas se consideraron
y qué quedó afuera. Los números de antes/después están medidos sobre el proyecto
corriendo de verdad, no estimados.

## TL;DR

`/search` pasó de **~18 segundos y 24 requests contra la API mock** a
**~2,7 ms (p95 3,4 ms) y 0 requests** en el camino caliente. La búsqueda se
sirve desde un read-model (Redis o memoria) que se precarga al arrancar, se
mantiene al día con los eventos del sistema legado y se reconcilia
periódicamente en background. Si la mock está caída, `/search` sigue
respondiendo con el último dato conocido.

---

## 1. Diagnóstico

### El problema

La implementación original resolvía `/search` consultando la mock **en vivo y
secuencialmente**: 1 request de clubes (3 s) + 1 por club para canchas (1 s c/u)
+ 1 por cancha para slots (500 ms c/u).

Medido con la zona de Rosario (7 clubes, 16 canchas):

| Métrica | Antes |
|---|---|
| Latencia de `/search` | ~18 s |
| Requests a la mock por búsqueda | 24 |
| Búsquedas posibles por minuto | 2 (después, 429) |

Con el límite de 60 req/min, **dos búsquedas y media agotan la cuota**. Un
tercer usuario en el mismo minuto recibía un 500.

### Comportamiento de la mock (leído del código, `mock/server.js`)

Detalles que condicionaron el diseño — todos verificados contra el código y
con el proyecto corriendo:

1. **Rate limit de ventana deslizante, no de ventana fija**: cada request
   incrementa un contador que se decrementa 60 s después de *recibirlo*. No
   hay "reset por minuto": son "a lo sumo 60 en cualquier ventana de 60 s".
2. **Los 429 "queman" capacidad para siempre**: si un request es rechazado,
   el contador se incrementa igual pero el decremento nunca se programa
   (`mock/server.js:16-29`, el `return` temprano saltea el refund). Cada 429
   achica el límite efectivo hasta reiniciar el proceso de la mock.
   **Conclusión: no alcanza con "tolerar" 429; hay que no provocarlos nunca.**
3. **Los slots viven anclados a una fecha base fija (`2022-08-20`)**: la mock
   guarda una única grilla de disponibilidad por cancha y reescribe el
   datetime por request (`datetime.replace('2022-08-20', date)`). Dos
   consecuencias enormes:
   - **Una reserva afecta *todas* las fechas de la ventana**, no una sola:
     `booked=true` se marca sobre el dato crudo, y el filtro `!slot.booked`
     aplica para cualquier fecha consultada.
   - El payload de los eventos `booking_*` siempre trae el datetime crudo
     (`2022-08-20 HH:mm`), así que en el read-model los slots se identifican
     por hora (`start`), nunca por fecha.
4. **Slots "pasada la medianoche"**: clubes con `close_time: 25` tienen slots
   con datetime `2022-08-21 00:00`. Como el `replace` no matchea, la mock los
   devuelve con ese datetime crudo intacto y siempre al final de la lista.
   El read-model replica exactamente esa semántica (`src/domain/model/slot-list.ts`).
5. **404 = vacío**: `/clubs/:id/courts` y `/slots` devuelven 404 cuando la
   lista está vacía (club sin canchas, cancha sin disponibilidad). El cliente
   HTTP los normaliza a `[]` en vez de tratarlos como error.
6. **`club_updated` / `court_updated` no mutan datos** en la mock (solo emiten
   el evento), pero el diseño no depende de eso: los handlers refetchean
   igual, como corresponde contra un sistema real.

### Números del dataset

2 zonas, 10 clubes, 22 canchas. Precargar todo con 7 días de disponibilidad:
`1 (zones) + 2 (clubs) + 10 (courts) + 22×7 (slots) = 167 requests` ≈ **3
minutos** a 55 req/min. Ese es el costo de un warmup completo desde cero.

---

## 2. Arquitectura de la solución

```
                    ┌────────────────────────────────────────────┐
 GET /search ──────►│ GetAvailabilityHandler (camino caliente)   │
                    │   read-model ──hit──► respuesta (~3 ms)    │
                    │      │ miss                                │
                    │      ▼                                     │
                    │   cliente resiliente (prioridad alta)      │
                    └──────┬─────────────────────────────────────┘
                           │
        ┌──────────────────▼──────────────────┐      ┌──────────────┐
        │ ResilientAlquilaTuCanchaClient      │─────►│   API mock   │
        │  token bucket 55/min (3 prioridades)│      │  (legada)    │
        │  circuit breaker                    │      └──────┬───────┘
        └──────────────────▲──────────────────┘             │ eventos
                           │                                ▼
        ┌──────────────────┴───────────────┐   ┌────────────────────────┐
        │ AvailabilitySyncService          │   │ EventsController       │
        │  warmup (boot) + reconciliación  │   │  4 handlers reales     │
        └──────────────────┬───────────────┘   └──────────┬─────────────┘
                           ▼                              ▼
                    ┌─────────────────────────────────────────┐
                    │ ClubRepository (read-model)             │
                    │  Redis (docker) / in-memory (local/test)│
                    └─────────────────────────────────────────┘
```

Se respetó la arquitectura hexagonal existente **extendiéndola**: dos puertos
de dominio (`AlquilaTuCanchaClient`, ya existente y ampliado; `ClubRepository`,
nuevo) y adaptadores de infraestructura para cada uno. La lógica de negocio
(handlers CQRS, servicio de sync) habla solo con puertos.

### 2.1 Read-model en Redis (con fallback in-memory)

**Decisión**: cachear en Redis, agregado vía `docker-compose.yml`, con un
adaptador in-memory equivalente cuando no hay `REDIS_URL` (desarrollo local y
tests).

**Por qué Redis y no solo memoria**: "soportar altos niveles de tráfico"
implica poder escalar horizontalmente. Con caché in-process, cada réplica
tendría su propia copia: N réplicas → N warmups (N×167 requests contra una
cuota de 60/min, imposible), y los eventos llegarían a una sola réplica
dejando a las demás desactualizadas. Con Redis el estado es uno solo:
cualquier réplica que reciba el evento actualiza a todas.

**Layout de claves** (en `redis-club.repository.ts`):

```
places                           SET de placeIds conocidos
place:{placeId}                  JSON number[] de ids de clubes (el orden importa)
club:{clubId}                    JSON Club
courts:{clubId}                  JSON Court[] (el orden importa)
slots:{clubId}:{courtId}:{date}  JSON Slot[] (el orden importa)
```

- Granularidad por entidad y no "un JSON gigante por búsqueda": los eventos
  patchean exactamente la clave afectada (un booking toca solo
  `slots:{club}:{court}:*`), sin invalidar el resto.
- **Sin TTL, a propósito**: el enunciado pide "mejor desactualizado que
  nada". La frescura la garantizan los eventos + la reconciliación, y la
  limpieza de fechas viejas la hace el job (`pruneDatesOutside`). Un TTL
  habría reintroducido misses en el camino caliente justo cuando la mock
  puede estar caída.
- El orden de los arrays se preserva tal como lo devuelve la mock, porque la
  respuesta de `/search` debe ser comparable contra el oráculo `/test`.

**Alternativas descartadas**: cachear la respuesta completa de `/search` por
`(placeId, date)` — simple pero la invalidación por evento obliga a descartar
búsquedas enteras (o a re-armarlas contra la mock); event sourcing formal —
sobredimensionado: el estado canónico ya vive en la mock, acá alcanza con un
read-model derivado (esto es, en esencia, el patrón CQRS que la app ya
insinúa con `@nestjs/cqrs`, llevado hasta el store).

### 2.2 Rate limiting: token bucket propio con prioridades

**Decisión**: implementar `TokenBucketQueue` (~100 líneas, en
`src/infrastructure/resilience/`) en lugar de usar `bottleneck` o `p-queue`.

**Por qué propio**:
1. La semántica del limitador de la mock es peculiar (ventana deslizante
   anclada a la recepción de cada request) y conviene replicarla exactamente;
   con `bottleneck` habría que aproximarla con `reservoir` + refresh, que es
   de ventana fija y desperdicia cuota o se pasa.
2. Necesitaba **3 niveles de prioridad**: un cache-miss de un usuario en
   vivo no puede quedar detrás de 150 requests de warmup. `high` (miss de
   búsqueda) > `normal` (resync por evento) > `low` (warmup/reconciliación).
3. El toolchain del template es viejo (TS 4.3); menos dependencias, menos
   fricción. Y la pieza es chica y 100% testeada con fake timers.

**Detalle que costó un bug real**: la primera versión devolvía el token 60 s
después de *enviar* el request. En una corrida de warmup real aparecieron
3× 429: la mock libera su contador 60 s después de *recibir*, y con el jitter
de conexión un request nuestro podía entrar antes de que la mock liberara el
anterior (llegamos a observar 61 requests en su ventana). El fix: refundar el
token 60 s después de la *respuesta* — siempre posterior a la recepción, por
construcción no podemos adelantarnos. Además el default es 55 (no 60) como
margen de defensa, configurable vía `ATC_MAX_REQUESTS_PER_MINUTE`.

### 2.3 Circuit breaker + degradación

`CircuitBreaker` propio (~90 líneas): tras N fallas consecutivas (default 3)
se abre 30 s y falla rápido; luego half-open deja pasar un solo request de
prueba. Razones para no usar `opossum`: la política necesaria es mínima, y el
matiz importante era propio del dominio — **los timeouts de cola no cuentan
como falla del upstream** (que un caller no quiera esperar su token no
significa que la mock esté caída).

La degradación vive en `GetAvailabilityHandler`: cada nivel (clubes, canchas,
slots) intenta store → upstream → fallback vacío, y **nunca lanza**. Mock
caída + dato cacheado = dato cacheado (stale). Mock caída + sin dato = `[]`
en esa rama, no un 500. Redis caído = pasa de largo al upstream. Esto está
cubierto por tests unitarios y es la implementación literal de "es preferible
devolver resultados desactualizados que no devolver nada".

### 2.4 Eventos: patch directo cuando el payload alcanza

| Evento | Acción | Requests a la mock |
|---|---|---|
| `booking_created` | `removeSlot` del read-model, **en todas las fechas cacheadas** de la cancha (ver punto 3 del diagnóstico), matcheando por `start` | 0 |
| `booking_cancelled` | `insertSlotSorted`: reinsertar el slot en su posición original (orden por datetime crudo legacy), idempotente | 0 |
| `court_updated` | refetch del detalle de la cancha (endpoint sin latencia artificial) y patch de `name`/`attributes`/`sports` | 1 |
| `club_updated` sin `openhours` | refetch del detalle del club (300 ms) y patch de metadata estática | 1 |
| `club_updated` con `openhours` | lo anterior + resync de disponibilidad de todo el club (canchas × 7 fechas) | 1 + canchas×7 |

- Los `booking_*` no tocan la mock: el payload trae todo. Es la única forma
  de que la disponibilidad refleje una reserva en milisegundos sin gastar
  cuota (refetchear costaría 7 requests por evento, insostenible con
  `EVENT_INTERVAL_SECONDS` bajo).
- Todos los handlers son **idempotentes** (eventos duplicados no corrompen) y
  **nunca lanzan** (un evento que falla se loguea y lo cubre la
  reconciliación).
- Los resyncs por `openhours` se **coalescen** por club: una ráfaga de
  eventos sobre el mismo club colapsa en una sola pasada en vuelo. Esto
  acota el gasto aunque el intervalo de eventos sea de 1 s.

### 2.5 Warmup + reconciliación

`AvailabilitySyncService`:

- **Warmup en el boot** (prioridad `low`): zonas → clubes → canchas → slots
  de la ventana de 7 días. ~167 requests ≈ 3 min (188 s medidos, 0×429). Mientras tanto la API ya
  sirve: lo que falta se resuelve por el camino de miss con prioridad `high`.
- **Reconciliación cada `RECONCILE_INTERVAL_SECONDS`** (default 300): misma
  pasada completa, más `pruneDatesOutside` que corre la ventana (entra
  "hoy+6", sale "ayer"). Es la red de seguridad contra eventos perdidos
  (por ejemplo, si esta API estuvo caída cuando la mock los emitió),
  duplicados, reinicios y drift acumulado.
- Si la mock está caída durante el warmup, falla con log y lo reintenta la
  reconciliación; la API nunca deja de servir.
- `SYNC_ENABLED=false` lo apaga (lo usan los tests e2e para no competir por
  la cuota de la mock).

La ventana es "hoy + 6 días" (7 fechas), según la regla del enunciado. Fechas
fuera de la ventana igual funcionan vía miss + fetch puntual; simplemente no
se precargan ni se mantienen calientes.

---

## 3. Números antes / después

Medidos con la mock y la API corriendo local (Node 22/24, Windows), zona
Rosario (7 clubes, 16 canchas). "Caliente" = después del warmup.

| Métrica | Antes | Después |
|---|---|---|
| Latencia `/search` (caliente) | ~18.000 ms | **2,0-2,7 ms prom / 2,7-3,4 ms p95** (n=100) |
| Latencia `/search` (fría, cache miss total) | ~18.000 ms | ~4.700 ms (fetch paralelo con prioridad alta) |
| Requests a la mock por búsqueda caliente | 24 | **0** |
| 1.000 requests concurrentes (1 instancia) | imposible (429/500) | **1.000×200 OK, ~530 req/s, p99 1,7 s, 0 requests a la mock** |
| Búsquedas servibles por minuto | ~2 | ilimitadas (no dependen de la cuota) |
| Mock caída | 500 | 200 con último dato conocido |
| 429 provocados | frecuentes | **0** (verificado en corrida completa de warmup + eventos) |

El costo: ~167 requests de warmup una única vez por arranque en frío (a
prioridad baja), más ~6-12 requests/min de mantenimiento por eventos y
reconciliación — todo dentro de la cuota y sin tocar jamás el camino caliente.

---

## 4. Testing

### Unitarios (43 tests, `npx jest`)

- `token-bucket-queue.spec`: capacidad, ventana deslizante con fake timers,
  orden de prioridades, timeout de espera, contabilidad ante fallas.
- `circuit-breaker.spec`: máquina de estados completa (closed → open →
  half-open → closed/open) y errores ignorados.
- `slot-list.spec`: semántica legacy (matcheo por hora, reescritura de fecha,
  slots de medianoche al final, idempotencia).
- `in-memory-club.repository.spec`: contrato del store, incluida la
  distinción miss (`undefined`) vs vacío cacheado (`[]`).
- `get-availability.handler.spec`: hit, miss+fetch+cache, stale con mock
  caída, degradación a vacío, prioridad alta en misses.
- `event-handlers.spec`: mutación correcta e idempotente del estado por cada
  evento, y que ningún handler lance ante fallas de store/cliente.
- `availability-sync.service.spec`: warmup completo, coalescing, poda de
  fechas, preferencia de placeIds conocidos sobre `/zones`.

### E2E (8 tests, `npx jest --config ./test/jest-e2e.json`, mock corriendo)

Comparación contra el oráculo `/test`: ambos placeIds, dos fechas dentro de
la ventana, cache-hit (con assert de latencia < 1 s), placeId inexistente,
parámetros inválidos (400 sin gastar cuota), y el ciclo completo
booking→cancelación vía `POST /events` verificando que el slot vuelve a su
posición original.

Dos decisiones de diseño del e2e que conviene conocer:

1. **Presupuesto de cuota**: la suite completa consume ~56 requests de la
   mock, calculados para entrar en la ventana de 60. Por eso corre con
   `SYNC_ENABLED=false` (el warmup competiría por la cuota) y conviene
   **reiniciar la mock antes de correrla** (recordar: los 429 queman
   capacidad permanentemente).
2. **`EVENT_INTERVAL_SECONDS` alto** (p. ej. 3600) para corridas
   deterministas: los eventos aleatorios mutan el oráculo en pleno test y
   además no pueden llegar a la app del e2e (supertest escucha en un puerto
   efímero, la mock publica a `:3000`). Esta flakiness ya existía en el
   test original (que tardaba 18 s por búsqueda, ventana enorme para un
   evento).

```bash
# correr e2e localmente
EVENT_INTERVAL_SECONDS=3600 node mock/server.js &
npx jest --config ./test/jest-e2e.json
```

`npm run lint` pasa limpio con la configuración del repo.

---

## 5. Configuración

| Variable | Default | Qué controla |
|---|---|---|
| `ATC_BASE_URL` | `http://localhost:4000` | URL de la mock |
| `REDIS_URL` | *(vacío → in-memory)* | Read-model compartido |
| `ATC_MAX_REQUESTS_PER_MINUTE` | `55` | Capacidad del token bucket |
| `ATC_HTTP_TIMEOUT_MS` | `10000` | Timeout de red por request |
| `CIRCUIT_FAILURE_THRESHOLD` | `3` | Fallas consecutivas para abrir |
| `CIRCUIT_RESET_TIMEOUT_MS` | `30000` | Tiempo abierto antes del probe |
| `SYNC_ENABLED` | `true` | Warmup + reconciliación |
| `RECONCILE_INTERVAL_SECONDS` | `300` | Frecuencia de reconciliación |

`docker-compose up` levanta api + mock + redis ya cableados.

---

## 6. Qué quedó afuera (y cómo lo encararía)

- **Warmup coordinado entre réplicas**: el coalescing de syncs es
  per-proceso; con N réplicas arrancando a la vez, todas harían warmup
  contra la misma cuota. Solución: lock distribuido en Redis
  (`SET warmup:lock NX EX`) para elegir un líder de sincronización, o mover
  warmup/reconciliación a un worker separado de las réplicas HTTP.
- **Atomicidad de los patches en Redis**: `patchClub`/`addSlot` son
  read-modify-write; dos réplicas procesando eventos del mismo club a la vez
  podrían pisarse. Con un evento cada ≥10 s el riesgo es teórico, pero la
  solución correcta es un script Lua (Redis ejecuta scripts atómicamente) o
  `WATCH`/`MULTI`.
- **Backoff con jitter para reintentos**: hoy un sync fallido espera a la
  próxima reconciliación. Un retry con backoff exponencial + jitter
  recuperaría más rápido tras caídas cortas.
- **Observabilidad**: contadores de hit/miss del read-model, profundidad de
  la cola del token bucket y estado del breaker expuestos como métricas
  (Prometheus) + un endpoint de health que incluya la edad del último sync.
- **Limpieza de placeIds basura**: un miss de un placeId inexistente cachea
  `[]` y lo suma a `places` (la reconciliación gasta 1 request/pasada en él).
  Acotado (el limitador protege), pero merecería un TTL corto para vacíos o
  validación contra `/zones`.
- **Los tests del store corren solo contra el adaptador in-memory**: el de
  Redis comparte los helpers de mutación (testeados) pero su integración
  (SCAN, pipelines) se verificó manualmente vía docker. Agregaría un test de
  contrato que corra la misma suite contra ambos adaptadores usando
  `testcontainers`.

---

## 7. Fuentes consultadas

- [NestJS - CQRS](https://docs.nestjs.com/recipes/cqrs) — el módulo que ya usa el template; de acá la forma de los `EventsHandler`/`QueryHandler`.
- [Martin Fowler - CQRS](https://martinfowler.com/bliki/CQRS.html) — criterio para separar el read-model de la fuente de verdad.
- [Martin Fowler - CircuitBreaker](https://martinfowler.com/bliki/CircuitBreaker.html) — la máquina de estados closed/open/half-open implementada.
- [AWS Builders' Library - Caching challenges and strategies](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/) — trade-offs de TTL vs invalidación explícita, y por qué "servir stale" es una decisión y no un accidente.
- [Token bucket](https://en.wikipedia.org/wiki/Token_bucket) — punto de partida del limitador; la variante final (refund post-respuesta) salió de leer el limitador de la mock.
- [Alistair Cockburn - Hexagonal Architecture](https://alistair.cockburn.us/hexagonal-architecture/) — para extender puertos/adaptadores sin romper el layout existente.
- [Redis - SCAN](https://redis.io/docs/latest/commands/scan/) — por qué SCAN y no KEYS para iterar claves en producción.
- [ioredis](https://github.com/redis/ioredis) — cliente elegido; se usó la v4 porque los types de la v5 requieren TypeScript > 4.3 (el del template).
- [RFC 5861 - stale-while-revalidate](https://datatracker.ietf.org/doc/html/rfc5861) — el patrón conceptual detrás de "servir lo último conocido mientras se refresca en background".
