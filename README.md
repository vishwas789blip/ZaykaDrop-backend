# ZaykaDrop — Backend Microservices

Event-driven food delivery backend built with **Node.js 22**, **TypeScript**, **Express 5**, **PostgreSQL**, **MongoDB**, **RabbitMQ**, **Socket.IO**, and **Cloudinary**.

---

## Architecture

```mermaid
flowchart TD
    Client["ZaykaDrop Frontend (React / Vite)"]

    Client --> Auth["auth (:5000)"]
    Client --> Rest["restaurent (:5001)"]
    Client --> Rider["rider (:5002)"]
    Client --> Realtime["realtime (:5004) - Socket.IO"]

    Auth --> Mongo[("MongoDB (Users & Roles)")]
    Rest --> PG[("PostgreSQL (Restaurants, Menus, Carts, Addresses, Orders)")]
    Rider --> PG

    Rest -->|x-internal-key| Utils["utils (:5003)"]
    Rider -->|x-internal-key| Utils
    Utils --> Cloudinary[("Cloudinary")]

    Rest -->|publish order_ready_for_rider| MQ[("RabbitMQ")]
    MQ -->|consume order_ready_queue| Rider

    Rest -->|x-internal-key /emit| Realtime
    Rider -->|x-internal-key /emit| Realtime
    Rider -->|x-internal-key /api/order/*| Rest
    Rest -->|x-internal-key /set-available| Rider
```

---

## Services Overview

| Service | Folder | Port | Database / Integration | Purpose |
|---|---|---|---|---|
| **Auth** | `auth/` | `5000` | MongoDB (Mongoose) | Email/password & Google OAuth2 auth, one-time role selection, `HS256` JWT issuance |
| **Restaurant** | `restaurent/` | `5001` | PostgreSQL (`pg`), RabbitMQ | Restaurants, menus, cart, addresses, server-side checkout & distance pricing, order lifecycle |
| **Rider** | `rider/` | `5002` | PostgreSQL (`pg`), RabbitMQ | Rider profiles, availability & GPS, nearby dispatch consumer, atomic order accept, earnings (IST) |
| **Utils** | `utils/` | `5003` | Cloudinary | Internal base64 image upload API (`data:image/*` validated, unique `zaykadrop/` folder) |
| **Realtime** | `realtime/` | `5004` | Socket.IO | Authenticated WebSocket server for order status updates, restaurant notifications, and live rider GPS |

---

## API Reference

Every service exposes `GET /health`.

### Auth Service (`:5000` — `/api/auth`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/register` | Public | Register with name, email, and password (6–72 chars) |
| `POST` | `/login` | Public | Login with email and password |
| `POST` | `/google` | Public | Sign up / login via Google OAuth2 auth code (requires verified email) |
| `PUT` | `/add/role` | Bearer JWT | One-time role selection (`customer`, `seller`, `rider`) |
| `GET` | `/me` | Bearer JWT | Fetch current user profile |

### Restaurant Service (`:5001`)

**Restaurants (`/api/restaurant`)**

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/all` | Public | Nearby restaurants (`latitude`, `longitude`, optional `radius`, `search`) |
| `GET` | `/:id` | Public | Single restaurant details |
| `POST` | `/new` | Seller | Create restaurant (multipart `image`, max 5 MB JPEG/PNG/WebP) |
| `GET` | `/my` | Seller | Fetch owner's restaurant (upgrades JWT with `restaurantId` when needed) |
| `PUT` | `/status` | Seller | Toggle open/closed status |
| `PUT` | `/edit` | Seller | Update name, description, and phone |

**Menu Items (`/api/menu`)**

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/all/:id` | Public | List menu items for a restaurant |
| `POST` | `/add` | Seller | Add dish (multipart `image`, positive `price`) |
| `DELETE` | `/:itemId` | Seller | Delete dish (owner verified) |
| `PUT` | `/status/:itemId` | Seller | Toggle item availability |

**Cart (`/api/cart`)** — all require Bearer JWT

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/get` | Get populated cart |
| `POST` | `/add` | Add/increment item (single-restaurant lock via PostgreSQL advisory lock) |
| `DELETE` | `/remove/:itemId` | Atomically decrement or remove item |
| `DELETE` | `/clear` | Clear user's cart |

**Addresses (`/api/address`)** — all require Bearer JWT

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/my` | List saved addresses |
| `POST` | `/new` | Add delivery address (10-digit phone, pincode, bounded coordinates) |
| `DELETE` | `/delete/:id` | Delete saved address |

**Orders (`/api/order`)**

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/new` | Bearer JWT | Place order inside atomic DB transaction; computes distance & rider payout server-side |
| `GET` | `/my` | Bearer JWT | Customer's confirmed orders (paid online or COD) |
| `GET` | `/single/:id` | Bearer JWT | Fetch single order (owner verified) |
| `GET` | `/:restaurantId` | Seller | Restaurant orders (optional `status` CSV and `limit`) |
| `PUT` | `/:orderId` | Seller | Advance status (`placed -> accepted -> preparing -> ready_for_rider`) |
| `POST` | `/mark-paid` | `x-internal-key` | Mark pending non-expired online order paid & emit `order:new` |
| `GET` | `/payment/:id` | `x-internal-key` | Fetch order summary for payment flow |
| `PUT` | `/assign/rider` | `x-internal-key` | Atomically assign rider when `ready_for_rider` |
| `GET` | `/current/rider` | `x-internal-key` | Active assigned/picked-up orders for a rider |
| `GET` | `/history/rider` | `x-internal-key` | Delivered orders for a rider |
| `PUT` | `/update/status/rider` | `x-internal-key` | Advance `rider_assigned -> picked_up -> delivered` (marks COD paid on delivery) |

### Rider Service (`:5002` — `/api/rider`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/new` | Rider | Create rider profile (multipart `image`, 10-digit phone, 12-digit Aadhar, DL, vehicle, location) |
| `GET` | `/myprofile` | Rider | Fetch rider profile |
| `PATCH` | `/toggle-availability` | Rider | Go online/offline with live coordinates |
| `PATCH` | `/location` | Rider | Update rider GPS coordinates |
| `GET` | `/earnings` | Rider | Today (IST) & lifetime trips/earnings |
| `POST` | `/accept/:orderId` | Rider | Atomically claim rider then assign order (compensates on failure) |
| `GET` | `/order/current-orders` | Rider | Fetch active deliveries |
| `GET` | `/order/history` | Rider | Fetch completed deliveries |
| `PUT` | `/order/update-status/:orderId` | Rider | Update status (`picked_up` or `delivered`) |
| `PUT` | `/set-available` | `x-internal-key` | Release rider availability after delivery |

### Utils Service (`:5003` — `/api`)

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/upload` | `x-internal-key` | Validate base64 image data URI and upload to Cloudinary |

### Realtime Service (`:5004`)

- **HTTP:** `POST /api/v1/internal/emit` (`x-internal-key`) — emit event to a Socket.IO room.
- **Socket.IO auth:** `handshake.auth.token` (HS256 JWT required).
- **Client events:** `join_restaurant` (seller only, matches `restaurantId`), `join_order_room`, `leave_order_room`, `rider:location-update` (rider only, validated coordinates).
- **Server events:** `order:new`, `order_status_updated`, `order:available`, `order:delivered`, `rider:location-update`.

---

## Environment Variables

Never commit `.env` files. Copy `.env.example` where provided and configure each service:

| Service | Required | Optional |
|---|---|---|
| `auth` | `MONGO_URI`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `PORT` (`5000`), `CLIENT_URL` |
| `restaurent` | `DATABASE_URL` (or `PGHOST`/`PGUSER`/`PGDATABASE`/`PGPASSWORD`), `JWT_SECRET`, `INTERNAL_SERVICE_KEY`, `RABBITMQ_URL`, `UTILS_SERVICE`, `REALTIME_SERVICE`, `RIDER_SERVICE` | `PORT` (`5001`), `DATABASE_SSL`, `DATABASE_SSL_REJECT_UNAUTHORIZED` (`true`), `ORDER_READY_QUEUE` (`order_ready_queue`), `CLIENT_URL` |
| `rider` | `DATABASE_URL` (or `PG*`), `JWT_SECRET`, `INTERNAL_SERVICE_KEY`, `RABBITMQ_URL`, `UTILS_SERVICE`, `REALTIME_SERVICE`, `RESTAURANT_SERVICE` | `PORT` (`5002`), `DATABASE_SSL`, `DATABASE_SSL_REJECT_UNAUTHORIZED` (`true`), `ORDER_READY_QUEUE` (`order_ready_queue`), `CLIENT_URL` |
| `utils` | `INTERNAL_SERVICE_KEY`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | `PORT` (`5003`), `CLIENT_URL` |
| `realtime` | `JWT_SECRET`, `INTERNAL_SERVICE_KEY` | `PORT` (`5004`), `CLIENT_URL` |

> Keep `JWT_SECRET` and `INTERNAL_SERVICE_KEY` **identical** across all services that use them.

---

## Local Development

Install and run each service (Node.js 22+ recommended):

```bash
cd auth       # or restaurent, rider, utils, realtime
npm ci
npm run build
npm start
```

### Seed Sample Data (Dev Only)

Both `restaurent/seed.js` and `rider/seed.js` refuse to run when `NODE_ENV=production`. Run after building:

```bash
cd restaurent && node seed.js
cd rider && node seed.js
```

---

## Docker Build & Deployment

Each service ships a hardened multi-stage `node:22-alpine` `Dockerfile` (`npm ci`, `NODE_ENV=production`, non-root `USER node`, no seed scripts copied into runtime images).

```bash
# Build and push images (example Docker Hub workflow)
docker build -t <dockerhub-user>/zaykadrop-auth:latest ./auth
docker build -t <dockerhub-user>/zaykadrop-restaurent:latest ./restaurent
docker build -t <dockerhub-user>/zaykadrop-rider:latest ./rider
docker build -t <dockerhub-user>/zaykadrop-utils:latest ./utils
docker build -t <dockerhub-user>/zaykadrop-realtime:latest ./realtime

docker push <dockerhub-user>/zaykadrop-auth:latest
docker push <dockerhub-user>/zaykadrop-restaurent:latest
docker push <dockerhub-user>/zaykadrop-rider:latest
docker push <dockerhub-user>/zaykadrop-utils:latest
docker push <dockerhub-user>/zaykadrop-realtime:latest
```

On platforms connected to a Docker registry (e.g. Render), trigger a **Manual Deploy** after pushing updated images. Verify each service with `GET /health`.

---

## Production Hardening Highlights

- **Constant-time internal auth** (`crypto.timingSafeEqual`) on every service-to-service endpoint.
- **Pinned `HS256` JWT verification** and startup fail-fast validation for critical environment variables.
- **Transactional & atomic SQL** (`FOR UPDATE` order creation, advisory lock on cart, conditional status transitions, atomic rider claiming with compensation).
- **Server-side pricing** — order distance and rider payout computed from stored coordinates, never trusted from client payloads.
- **Continuous RabbitMQ reconnect** with capped exponential backoff (`1s -> 30s`), `prefetch(10)`, and graceful channel/connection shutdown.
- **Safe uploads** — 5 MB limit, JPEG/PNG/WebP filter, strict base64 image data URI validation, `resource_type: "image"`.
- **PostgreSQL TLS** — `rejectUnauthorized: true` by default for remote hosts.
- **Graceful shutdown** with forced-exit timeout and clean pool/socket teardown.
