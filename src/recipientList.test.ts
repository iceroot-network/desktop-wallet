import { expect, test } from "vitest";
import { parseRecipients } from "./recipientList";

test("a single optional header, UTF-8 BOM, quoted columns, blank lines and physical line numbers", () => {
  const result = parseRecipients('\uFEFF"Address","Amount"\r\n"sample-one","1.20"\n\n Orchard ; 0.01\rsample-two\t3', null, 2, 3);
  expect(result.errors).toEqual([]);
  expect(result.rows).toEqual([
    { recipient: "sample-one", amount: "1.20", line: 2 },
    { recipient: "Orchard", amount: "0.01", line: 4 },
    { recipient: "sample-two", amount: "3", line: 5 },
  ]);
});

test.each(["address", "RECIPIENT", '"Address"'])("an ambiguous single column needs an explicit choice for %s", first => {
  const input = "\uFEFF \r\n" + first + "\r\norchard";
  const undecided = parseRecipients(input, "2", 2, 2);
  expect(undecided.rows).toEqual([]);
  expect(undecided.errors).toEqual([{ line: 2, message: "Is the first row a recipient or a header?" }]);
  const named = parseRecipients(input, "2", 2, 2, "recipient");
  expect(named.errors).toEqual([]);
  expect(named.rows.map(row => row.line)).toEqual([2, 3]);
  expect(parseRecipients(input, "2", 2, 1, "recipient").errors).toEqual([{
    line: 3, message: "Too many recipients. The list has 2 rows. There is room for 1 more recipient here. Split the list into smaller groups.",
  }]);
  expect(parseRecipients(input, "2", 2, 1, "header").rows).toEqual([{ recipient: "orchard", amount: "2", line: 3 }]);
  expect(parseRecipients("orchard\naddress", "2", 2, 2, "header").rows).toHaveLength(2);
  expect(parseRecipients("recipient\t", "2", 2, 2, "header").errors[0].line).toBe(1);
});

test("an oversized list counts nonempty rows after the header and reports the first excess line", () => {
  const list = Array.from({ length: 1400 }, (_, i) => "sample-" + i + ",1").join("\r\n");
  const result = parseRecipients("\naddress,amount\r\n\n" + list + "\n  \n", null, 2, 256);
  expect(result.errors).toEqual([{
    line: 260,
    message: "Too many recipients. The list has 1,400 rows. You can add 256 more recipients here. Split the list into smaller groups.",
  }]);
  const names = "recipient\n" + Array.from({ length: 17 }, (_, i) => "sample-" + i).join("\n");
  expect(parseRecipients(names, "1", 2, 1, "header").errors).toEqual([{
    line: 3,
    message: "Too many recipients. The list has 17 rows. There is room for 1 more recipient here. Split the list into smaller groups.",
  }]);
  expect(parseRecipients("orchard,1", null, 2, 0).errors).toEqual([{
    line: 1, message: "Too many recipients. There is no room for more recipients here.",
  }]);
});

test("an oversized list retains earlier errors and counts the rows after the first excess", () => {
  const result = parseRecipients("sample-one,0\n\nsample-two,2\nsample-three,3\n\nsample-four,4", null, 2, 2);
  expect(result.errors).toEqual([
    { line: 1, message: "The amount must be more than zero." },
    { line: 4, message: "Too many recipients. The list has 4 rows. You can add 2 more recipients here. Split the list into smaller groups." },
  ]);
});

test.each([
  [0, "5E+2", "10 instead of 1E+01"],
  [1, "2.3e4", "0.1 instead of 1E-01"],
  [2, "9e-12", "0.01 instead of 1E-02"],
  [6, "1E-06", "0.000001 instead of 1E-06"],
  [18, "3e+900", "0.000001 instead of 1E-06"],
] as const)("scientific notation stays rejected with a precision-safe example for %i decimals", (decimals, amount, example) => {
  for (const result of [
    parseRecipients("orchard," + amount, null, decimals, 2),
    parseRecipients("orchard", amount, decimals, 2),
  ]) {
    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([{ line: 1, message: "Enter the amount as a decimal number, for example " + example + "." }]);
  }
  const valid = example.split(" ")[0];
  expect(parseRecipients("orchard," + valid, null, decimals, 1).rows[0].amount).toBe(valid);
});

test("shared amounts never replace amounts supplied on individual rows", () => {
  const result = parseRecipients("recipient\n sample-one\nsample-two\norchard,9", " 2.5 ", 2, 4, "header");
  expect(result.rows.map(row => row.amount)).toEqual(["2.5", "2.5"]);
  expect(result.errors.map(row => row.line)).toEqual([4]);
  expect(parseRecipients("address\nsample-one", "0", 6, 10, "header").errors[0].line).toBe(2);
});

test.each(["0", "0.00", "-1", "1e2", ".", "2.001", "5 0", "8.1.2", "+1", "1,00", "1;2", "9".repeat(61)])(
  "rejects malformed, nonpositive or out of range amounts such as %s", value => {
    const result = parseRecipients("address,amount\n\nsample-one," + value, null, 2, 2);
    expect(result.rows).toEqual([]);
    expect(result.errors.map(row => row.line)).toEqual([3]);
  },
);

test("rejects empty fields, extra columns, malformed quotes and repeated headers", () => {
  const result = parseRecipients('address,amount\n,2\nsample-one,\nsample-two\t3\t4\n"sample-three,3\naddress,amount', null, 2, 10);
  expect(result.errors.map(row => row.line)).toEqual([2, 3, 4, 5, 6]);
  expect(parseRecipients("sample-one,1.1", null, 0, 1).errors).toHaveLength(1);
  expect(parseRecipients("sample-one,0.000000000000000001", null, 18, 1).errors).toEqual([]);
});

test.each([16, 256])("respects a capacity of %i after subtracting manual rows", limit => {
  const list = Array.from({ length: limit }, (_, i) => "sample-" + i + ",1").join("\n");
  expect(parseRecipients(list, null, 2, limit).rows).toHaveLength(limit);
  expect(parseRecipients(list + "\nsample-extra,1", null, 2, limit).errors[0].line).toBe(limit + 1);
  expect(parseRecipients(list, null, 2, limit - 1).errors[0].line).toBe(limit);
});
