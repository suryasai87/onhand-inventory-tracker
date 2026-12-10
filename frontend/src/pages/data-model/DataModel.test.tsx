import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import oit from "../../modules/datamodel/__fixtures__/oit-data-model.json";
import { toErModel } from "../../modules/datamodel";
import { allReads } from "../../test/fixtures";
import { renderWithApp, stubFetch } from "../../test/render";
import DataModel from "./DataModel";

const SLOW = { timeout: 8000 };
const num = (n: number) => n.toLocaleString("en-US");

describe("Data Model page", () => {
  it("renders the ER explorer from /api/data-model with stats, the source pill and this app's legend", async () => {
    stubFetch({ ...allReads(), "/api/data-model": oit });
    renderWithApp(<DataModel />, { route: "/data-model" });
    const stats = await screen.findByTestId("data-model-stats");
    expect(stats).toHaveTextContent(`${oit.lakebase.tables.length}Lakebase tables`);
    expect(stats).toHaveTextContent(`${oit.domains.length}Domains`);
    expect(stats).toHaveTextContent(`${oit.relationships.length}Foreign keys`);
    expect(stats).toHaveTextContent(`${num(oit.totals.lakebase_rows)}Rows`);
    expect(screen.queryByTestId("data-model-derived")).not.toBeInTheDocument();
    expect(await screen.findByTestId("erd-canvas", {}, SLOW)).toHaveAttribute("data-level", "architecture");
    expect(within(screen.getByTestId("erd")).getAllByTestId("source-pill")[0]).toHaveAttribute("data-source", "lakebase");
    expect(screen.getByTestId("erd-legend")).toHaveTextContent("Databricks SQL");
    expect(screen.getByTestId("erd-legend")).not.toHaveTextContent("MLflow");
    expect(screen.getByText(toErModel(oit).footnote)).toBeInTheDocument();
  });

  it("clicking the single Lakebase node zooms into every domain across the four Lakebase lanes", async () => {
    stubFetch({ ...allReads(), "/api/data-model": oit });
    renderWithApp(<DataModel />, { route: "/data-model" });
    await screen.findByTestId("erd-canvas", {}, SLOW);
    fireEvent.click(await screen.findByTestId("erd-arch-lakebase"));
    await waitFor(() => expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-level", "domain"), SLOW);
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "");
    expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-domains", String(oit.domains.length));
  });

  it("an older payload without the ER fields still renders and says what was derived", async () => {
    const v1 = JSON.parse(JSON.stringify(oit)) as Record<string, unknown>;
    delete v1.domains;
    delete v1.relationships;
    delete v1.architecture;
    stubFetch({ ...allReads(), "/api/data-model": v1 });
    renderWithApp(<DataModel />, { route: "/data-model" });
    expect(await screen.findByTestId("data-model-derived")).toHaveTextContent("domains, relationships, architecture");
    expect(await screen.findByTestId("erd-canvas", {}, SLOW)).toHaveAttribute("data-level", "architecture");
  });

  it("error and empty states", async () => {
    stubFetch({ ...allReads(), "/api/data-model": { __reject: true } });
    const { unmount } = renderWithApp(<DataModel />, { route: "/data-model" });
    expect(await screen.findByTestId("error-state")).toHaveTextContent("The data model could not load");
    unmount();
    stubFetch({ ...allReads(), "/api/data-model": { source: "synthetic", as_of: null, lakebase: { tables: [] } } });
    renderWithApp(<DataModel />, { route: "/data-model" });
    expect(await screen.findByText("The data model is empty")).toBeInTheDocument();
  });
});
