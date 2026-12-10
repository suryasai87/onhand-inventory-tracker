# API contract

Types: `frontend/src/lib/types.ts` (single source of truth for payload shapes). All routes are under `/api`.
Reads always answer **200** with an `Envelope` (`source` = `lakebase` | `warehouse` | `synthetic`); writes answer
2xx or `{detail, code}` with **400** (validation) → **503** (store down / kiosk) → **403** (role) → **404** → **409**
(conflict / stale version / already open).

Identity: `X-Forwarded-Email` (Databricks Apps proxy). Locally `OIT_LOCAL_USER`.

## Reads

| Route | Response type | Notes |
|---|---|---|
| `GET /api/health` | `Health` | |
| `GET /api/me` | `Me` | |
| `GET /api/overview` | `Overview` | Control tower |
| `GET /api/positions?site_id=&category=&status=&q=` | `PositionsResponse` | `status` accepts one StockStatus or `breached` (LOW+CRITICAL+STOCKOUT) |
| `GET /api/positions/{site_id}/{material_id}` | `PositionDetail` | 404-free: unknown ids → `{source, position: null}` is NOT used; the UI should treat a 404 `{detail, code:"not_found"}` as "not found" |
| `GET /api/alerts?status=open\|all\|OPEN\|ACKNOWLEDGED\|RESOLVED&site_id=` | `AlertsResponse` | `open` (default) = OPEN + ACKNOWLEDGED |
| `GET /api/requests?status=open\|all\|<RequestStatus>&site_id=` | `RequestsResponse` | `open` (default) = DRAFT + SUBMITTED + ORDERED |
| `GET /api/requests/draft?site_id=&material_id=&alert_id=` | `RequestDraft` | `alert_id` alone is enough (email deep link) |
| `GET /api/notifications?status=&kind=&limit=` | `NotificationsResponse` | newest first, default limit 200 |
| `GET /api/notifications/{id}` | `NotificationDetail` | rendered email preview |
| `GET /api/scenarios` | `ScenariosResponse` | plant-floor demo scenarios |
| `GET /api/routing` | `RoutingResponse` | who gets which email |
| `GET /api/settings/delivery` | `DeliverySettings` | |
| `GET /api/admins` | `AdminsResponse` | admins only (403 otherwise) |
| `GET /api/directory/workspace-users?q=` | `WorkspaceUsersResponse` | admin picker (SCIM as the app SP) |
| `GET /api/audit?limit=` | `AuditResponse` | |
| `GET /api/data-model` | ER payload (the er-data-model payload shape) | `lakebase.tables`, `domains`, `relationships`, `architecture` |
| `GET /api/platform/resources` | `PlatformResources` | "Where it runs" deep links |

## Writes

| Route | Body | Response | Who |
|---|---|---|---|
| `POST /api/movements` | `MovementInput` | `WriteResult` | anyone signed in |
| `POST /api/scenarios/{scenario_id}/run` | `{}` | `WriteResult` | anyone signed in |
| `PUT /api/thresholds/{site_id}/{material_id}` | `ThresholdInput` | `{position: Position, events: ActivityEvent[]}` | admin or site ALERT_OWNER/APPROVER |
| `POST /api/alerts/{alert_id}/acknowledge` | `{note?: string}` | `{alert: Alert}` | anyone signed in |
| `POST /api/requests` | `RequestInput` | `{request: ReplenishmentRequest, events: ActivityEvent[]}` | anyone signed in (409 if one is open) |
| `POST /api/requests/{id}/submit` | `{version: number}` | `{request, events}` | anyone signed in |
| `POST /api/requests/{id}/approve` | `{version: number, note?: string}` | `{request, events}` (status → ORDERED, PO issued) | admin or site APPROVER |
| `POST /api/requests/{id}/reject` | `{version: number, note: string}` | `{request, events}` | admin or site APPROVER |
| `POST /api/requests/{id}/cancel` | `{version: number, note: string}` | `{request, events}` | requester or admin |
| `POST /api/requests/{id}/receive` | `{received_qty?: number}` | `WriteResult & {request}` | anyone signed in (simulates the ERP goods receipt) |
| `POST /api/notifications/test` | `{}` | `{notification: Notification}` | anyone signed in (emails the caller) |
| `POST /api/notifications/{id}/retry` | `{}` | `{notification}` | admin |
| `PUT /api/routing` | `AssignmentInput` | `RoutingResponse` | admin |
| `POST /api/contacts` / `PUT /api/contacts/{contact_id}` | `ContactInput` | `{contact: Contact}` | admin |
| `PUT /api/settings/delivery` | `DeliverySettingsInput` | `DeliverySettings` | admin |
| `POST /api/assess` | `{}` | `{assessed: number, events: ActivityEvent[]}` | admin |
| `POST /api/demo/reset` | `{reason: string}` | `{ok: true}` | admin |
| `POST /api/admins` | `{email, reason}` | `AdminsResponse` | admin |
| `DELETE /api/admins/{email}?reason=` | – | `AdminsResponse` | admin (deployer/bootstrap/last admin → 409) |
