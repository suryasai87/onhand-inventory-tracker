"""Runtime settings — every value comes from the environment the bundle injects (``resources/app.yml``).

Nothing workspace-specific is hard-coded: another workspace gets its own Lakebase project, UC catalog,
warehouse and admins from its own deployment. Locally ``scripts/run_local.sh`` sets the same ``OIT_*`` variables.

| env                       | meaning                                                                       |
|---------------------------|-------------------------------------------------------------------------------|
| OIT_APP_NAME              | app name (titles, job run names, Where-it-runs links)                         |
| OIT_WAREHOUSE_ID          | SQL warehouse: warehouse read tier + the SQL alerts that send the emails       |
| OIT_LAKEBASE_PROJECT      | Lakebase autoscale project (branch ``production`` = the live store)           |
| OIT_LAKEBASE_BRANCH       | live branch id (default ``production``)                                       |
| OIT_LAKEBASE_ENDPOINT     | endpoint id on the live branch (default ``primary``)                          |
| OIT_LAKEBASE_DATABASE     | Postgres database (default ``databricks_postgres``)                           |
| OIT_APP_SCHEMA            | app-owned Postgres schema (default ``oit``; local dev uses ``oit_dev``)        |
| OIT_UC_CATALOG            | UC catalog the Lakebase database is registered as (warehouse tier + alerts)   |
| OIT_PLATFORM_ADMINS       | ``<deployer>,<optional extra bootstrap admins>`` — the first is the deployer   |
| OIT_ALLOW_MUTATIONS       | ``false`` = kiosk mode: every write answers 503                               |
| OIT_FORCE_TIER            | ``lakebase`` / ``warehouse`` / ``synthetic`` — pin the read tier (dev/tests)    |
| OIT_DISPATCH_ENABLED      | ``false`` = never send real email (everything stays in the outbox)            |
| OIT_SWEEP_INTERVAL_S      | background re-assessment of every position (default 120 s)                    |
| OIT_APP_URL               | public app URL for email links (resolved from the Apps API when unset)         |
| OIT_COMPANY               | display name of the (synthetic) manufacturing network                        |
| OIT_PROFILE               | CLI profile for local runs (ignored on Apps, where the SP is injected)       |
| OIT_LOCAL_USER            | identity used locally when no ``X-Forwarded-Email`` header is present        |
| OIT_PORT                  | local port (Apps injects DATABRICKS_APP_PORT, which always wins)             |
| OIT_SKIP_MIGRATIONS / OIT_BACKGROUND | test switches (startup migrations, background threads)           |
"""
from __future__ import annotations

import functools
import os
import threading
from dataclasses import dataclass
from typing import TYPE_CHECKING

from backend import __version__

if TYPE_CHECKING:  # pragma: no cover
    from databricks.sdk import WorkspaceClient

TIER_NAMES = ("lakebase", "warehouse", "synthetic")


def _env(name: str, default: str = "") -> str:
    value = os.environ.get(name)
    if value is None:
        return default
    value = value.strip()
    # Databricks Apps rejects empty env values, so bundles pass the sentinel "none" for "unset".
    return default if value.lower() in ("", "none", "null") else value


def _flag(name: str, default: bool) -> bool:
    raw = _env(name, "true" if default else "false").lower()
    return raw in ("1", "true", "yes", "on")


def _int(name: str, default: int) -> int:
    try:
        return int(_env(name, str(default)))
    except ValueError:
        return default


def _emails(raw: str) -> tuple[str, ...]:
    seen: list[str] = []
    for part in raw.replace(";", ",").split(","):
        email = part.strip().strip('"').strip("'").lower()
        if email and "@" in email and email not in seen:
            seen.append(email)
    return tuple(seen)


@dataclass(frozen=True, kw_only=True)
class Settings:
    app_name: str
    warehouse_id: str
    lakebase_project: str
    lakebase_branch: str = "production"
    lakebase_endpoint: str = "primary"
    lakebase_database: str = "databricks_postgres"
    app_schema: str = "oit"
    uc_catalog: str
    platform_admins: tuple[str, ...]          # deployer first, then optional bootstrap admins
    kiosk: bool                               # OIT_ALLOW_MUTATIONS=false → every write answers 503
    force_tier: str | None = None
    dispatch_enabled: bool = True
    sweep_interval_s: int = 120
    app_url: str | None = None
    company: str = "Northbridge Life Sciences"
    profile: str | None = None
    local_user: str | None = None
    version: str = __version__
    on_databricks_apps: bool = False

    @property
    def deployer(self) -> str | None:
        return self.platform_admins[0] if self.platform_admins else None

    def endpoint_path(self) -> str:
        return (f"projects/{self.lakebase_project}/branches/{self.lakebase_branch}"
                f"/endpoints/{self.lakebase_endpoint}")

    def uc_view(self, name: str) -> str:
        """Backticked ``<uc_catalog>.<app_schema>.<name>`` — the Lakebase object as the warehouse sees it."""
        return f"`{self.uc_catalog}`.`{self.app_schema}`.`{name}`"


def _load() -> Settings:
    app_name = _env("OIT_APP_NAME", "onhand-inventory-tracker")
    force = _env("OIT_FORCE_TIER").lower() or None
    if force is not None and force not in TIER_NAMES:
        force = None
    return Settings(
        app_name=app_name,
        warehouse_id=_env("OIT_WAREHOUSE_ID") or _env("DATABRICKS_WAREHOUSE_ID"),
        lakebase_project=_env("OIT_LAKEBASE_PROJECT", app_name),
        lakebase_branch=_env("OIT_LAKEBASE_BRANCH", "production"),
        lakebase_endpoint=_env("OIT_LAKEBASE_ENDPOINT", "primary"),
        lakebase_database=_env("OIT_LAKEBASE_DATABASE") or _env("PGDATABASE", "databricks_postgres"),
        app_schema=_env("OIT_APP_SCHEMA", "oit"),
        uc_catalog=_env("OIT_UC_CATALOG", "onhand_inventory_lb"),
        platform_admins=_emails(_env("OIT_PLATFORM_ADMINS")),
        kiosk=not _flag("OIT_ALLOW_MUTATIONS", True),
        force_tier=force,
        dispatch_enabled=_flag("OIT_DISPATCH_ENABLED", True),
        sweep_interval_s=max(15, _int("OIT_SWEEP_INTERVAL_S", 120)),
        app_url=(_env("OIT_APP_URL").rstrip("/") or None),
        company=_env("OIT_COMPANY", "Northbridge Life Sciences"),
        profile=_env("OIT_PROFILE") or None,
        local_user=(_env("OIT_LOCAL_USER").lower() or None),
        on_databricks_apps=bool(os.environ.get("DATABRICKS_APP_NAME") or os.environ.get("DATABRICKS_APP_PORT")),
    )


@functools.lru_cache(maxsize=1)
def get_settings() -> Settings:
    return _load()


def reset_settings() -> None:
    """Re-read the environment (tests, and after a local env change). Also drops the workspace client."""
    global _client
    get_settings.cache_clear()
    with _client_lock:
        _client = None


_client: "WorkspaceClient | None" = None
_client_lock = threading.Lock()


def workspace_client() -> "WorkspaceClient":
    """One WorkspaceClient per process.

    On Databricks Apps the runtime injects the app service principal (``DATABRICKS_CLIENT_ID`` /
    ``DATABRICKS_CLIENT_SECRET``) and the SDK default chain picks it up — a profile must NOT be used there
    (there is no ~/.databrickscfg). Locally ``OIT_PROFILE`` selects the CLI profile.
    """
    global _client
    with _client_lock:
        if _client is None:
            from databricks.sdk import WorkspaceClient

            profile = get_settings().profile
            if profile and not os.environ.get("DATABRICKS_CLIENT_ID"):
                _client = WorkspaceClient(profile=profile)
            else:
                _client = WorkspaceClient()
        return _client


def workspace_host() -> str:
    """``https://<workspace>`` (no trailing slash), or "" when it cannot be resolved."""
    host = os.environ.get("DATABRICKS_HOST", "")
    if not host:
        try:
            host = workspace_client().config.host or ""
        except Exception:  # noqa: BLE001 — link builders must never fail
            host = ""
    host = host.rstrip("/")
    if host and not host.startswith("http"):
        host = f"https://{host}"
    return host


_app_url_cache: dict = {"value": None, "at": 0.0}


def app_url() -> str | None:
    """Public URL of this app (email deep links). ``OIT_APP_URL`` wins; else the Apps API (cached 10 min)."""
    import time

    s = get_settings()
    if s.app_url:
        return s.app_url
    if _app_url_cache["value"] and time.time() - _app_url_cache["at"] < 600:
        return _app_url_cache["value"]
    if not s.on_databricks_apps:
        return None
    try:
        url = (workspace_client().apps.get(os.environ.get("DATABRICKS_APP_NAME") or s.app_name).url or "").rstrip("/")
    except Exception:  # noqa: BLE001 — links degrade to relative paths
        url = ""
    _app_url_cache.update(value=url or None, at=time.time())
    return url or None
