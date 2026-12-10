import { lazy } from "react";
import { RouteObject } from "react-router-dom";
import { Layout } from "./shell/Layout";

// Every page is a lazy chunk; Layout wraps each in an ErrorBoundary (reset on navigation) + Suspense.
const HowItWorks = lazy(() => import("./pages/how-it-works/HowItWorks"));
const ControlTower = lazy(() => import("./pages/control-tower/ControlTower"));
const Inventory = lazy(() => import("./pages/inventory/Inventory"));
const PositionDetail = lazy(() => import("./pages/inventory/PositionDetail"));
const Alerts = lazy(() => import("./pages/alerts/Alerts"));
const Replenishment = lazy(() => import("./pages/replenishment/Replenishment"));
const RaiseRequest = lazy(() => import("./pages/replenishment/RaiseRequest"));
const Outbox = lazy(() => import("./pages/notifications/Outbox"));
const Simulator = lazy(() => import("./pages/simulate/Simulator"));
const Settings = lazy(() => import("./pages/settings/Settings"));
const DataModel = lazy(() => import("./pages/data-model/DataModel"));
const NotFound = lazy(() => import("./pages/NotFound"));

export const PAGE_ROUTES: RouteObject[] = [
  { index: true, element: <ControlTower /> },
  { path: "how-it-works", element: <HowItWorks /> },
  { path: "inventory", element: <Inventory /> },
  { path: "inventory/:siteId/:materialId", element: <PositionDetail /> },
  { path: "alerts", element: <Alerts /> },
  { path: "replenishment", element: <Replenishment /> },
  { path: "replenishment/new", element: <RaiseRequest /> },
  { path: "notifications", element: <Outbox /> },
  { path: "simulate", element: <Simulator /> },
  { path: "settings", element: <Settings /> },
  { path: "data-model", element: <DataModel /> },
  { path: "*", element: <NotFound /> },
];

export const ROUTES: RouteObject[] = [{ path: "/", element: <Layout />, children: PAGE_ROUTES }];
