import { describe, expect, it } from "vitest";
import { CSV_TEMPLATE, parseRecipientCsv, splitCsvLine, splitIntoBatches } from "./recipientCsv";

describe("splitCsvLine", () => {
  it("keeps commas inside quoted cells", () => {
    expect(splitCsvLine('0x1,"Doe, Jane",25')).toEqual(["0x1", "Doe, Jane", "25"]);
    expect(splitCsvLine('0x1,"Say ""hi""",5')).toEqual(["0x1", 'Say "hi"', "5"]);
  });
});

describe("parseRecipientCsv", () => {
  it("reads the template with names", () => {
    const { lines, errors } = parseRecipientCsv(CSV_TEMPLATE);
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toEqual({ line: 3, recipient: "bob.stark", name: "Bob (backend)", amount: "980.50" });
  });

  it("follows header column order", () => {
    const { lines } = parseRecipientCsv("Amount;Name;Wallet\n12;Ann;0xabc\n");
    expect(lines).toEqual([{ line: 2, recipient: "0xabc", name: "Ann", amount: "12" }]);
  });

  it("guesses columns without a header", () => {
    const { lines } = parseRecipientCsv("Ann,0xabc,12\nbob.stark,7\ncarl.stark 3");
    expect(lines.map((l) => [l.recipient, l.name, l.amount])).toEqual([
      ["0xabc", "Ann", "12"],
      ["bob.stark", undefined, "7"],
      ["carl.stark", undefined, "3"],
    ]);
  });

  it("strips $ and thousand separators from amounts, and skips comments and a BOM", () => {
    const { lines } = parseRecipientCsv('﻿address,name,amount\n# march\n0x1,Ann,"$1,250.00"');
    expect(lines[0].amount).toBe("1250.00");
  });

  it("reports lines it cannot read", () => {
    const { errors } = parseRecipientCsv("a,b,c,d\n0x1,Ann,");
    expect(errors.map((e) => e.line)).toEqual([1, 2]);
  });

  it("caps the sheet", () => {
    const text = Array.from({ length: 4 }, (_, i) => `0x${i + 1}, ${i + 1}`).join("\n");
    expect(parseRecipientCsv(text, 3).errors).toEqual([{ line: 4, message: expect.stringContaining("at most 3") }]);
  });
});

describe("splitIntoBatches", () => {
  it("splits into batches of the given size", () => {
    expect(splitIntoBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(splitIntoBatches([], 50)).toEqual([]);
  });
});
