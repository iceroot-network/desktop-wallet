// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CreateAsset } from "./AssetTools";
import { NamesPage } from "./NamesPage";
import { FUNDED_ADDRESS } from "./test/heartwoodReplay";
import { testOperationScreen } from "./test/operationScreen";
import type { AccountOperations } from "./walletOperations";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const identity = { name: null, vote: [], validator: false, nonce: 0n };

async function permissionForm(height = 146_395n) {
  const { props } = testOperationScreen({ kind: "name-authorization" });
  props.operations.identity.mockResolvedValue({ ...identity, name: "alder", nonce: 4n });
  render(<NamesPage {...props} canSign height={height} />);
  fireEvent.click(await screen.findByRole("button", { name: "Give permission to claim a name" }));
  fireEvent.change(screen.getByLabelText("New holder address"), { target: { value: FUNDED_ADDRESS } });
  return screen.getByLabelText<HTMLInputElement>("Expiry block");
}
test.each([" 146500", "146500 "])("a permission expiry pasted as %j is taken", async value => {
  const field = await permissionForm();
  fireEvent.paste(field, { clipboardData: { getData: () => value } });
  if (field.value === "") fireEvent.change(field, { target: { value } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review permission" }).disabled).toBe(false);
});
test("a permission expiry typed as the page shows the block is refused for the right reason", async () => {
  const field = await permissionForm();
  expect(within(document.body).getByText("146,395")).toBeTruthy();
  fireEvent.change(field, { target: { value: "146,500" } });
  expect(screen.getByRole("alert").textContent).toContain("digits only");
});
test("a permission expiry in the past keeps its sentence", async () => {
  const field = await permissionForm();
  fireEvent.change(field, { target: { value: "146395" } });
  expect(screen.getByRole("alert").textContent).toContain("after the next block");
});

test.each([["OAK ", true], [" OAK", true], ["O K", false], ["oak", false]] as const)("a symbol pasted as %j, beside a name and a supply with a space", async (symbol, good) => {
  const base = testOperationScreen({ kind: "asset-create", operation: { name: "Oak", symbol: "OAK", decimals: 2, supply: "10000", metadata: null, distribution: [], creatorRemainder: "10000" } });
  const wallet = { id: "w1", name: "w", kind: "phrase", address: FUNDED_ADDRESS, createdAt: "" };
  const operations = { ...base.props.operations, platform: { command: async (name: string, args: Record<string, unknown>) => {
    const res = await base.command(name, args);
    return name === "id_draft_asset_create" ? { ...(res as object), createdAsset: "a1".repeat(32) } : res;
  }, lockSettled: vi.fn() }, wallet: () => wallet, addressCheck: () => null } as unknown as AccountOperations;
  render(<CreateAsset operations={operations} walletName="w" onExit={vi.fn()} onActivity={vi.fn()} onChanged={vi.fn()} height={40n} />);
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fill("Asset name", "Oak "); fireEvent.paste(screen.getByLabelText("Symbol"), { clipboardData: { getData: () => symbol } }); fill("Decimals", "2"); fill("Whole supply", "100 ");
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  expect(review.disabled).toBe(!good);
  if (!good) return;
  fireEvent.click(review);
  await screen.findByRole("button", { name: "Sign and send" });
  const made = base.command.mock.calls.find(([name]) => name === "id_draft_asset_create")![1];
  expect(JSON.stringify(made)).toContain("OAK");
  expect(JSON.stringify(made)).not.toContain("OAK ");
});
