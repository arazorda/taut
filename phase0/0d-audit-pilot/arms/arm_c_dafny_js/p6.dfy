module Billing.Invoice {
  const MAX_ITEMS: int := 500
  const QTY_MAX: int := 10_000
  const UNIT_PRICE_MAX_CENTS: int := 100_000_000 // $1,000,000.00
  const TAX_RATE_MAX_BPS: int := 3_000 // 30.00%
  const INVOICE_USD_MAX_CENTS: int := 1_000_000_000_000_000 // $10,000,000,000,000.00

  type Qty = x: int | 1 <= x <= QTY_MAX
  type UnitPrice = x: int | 0 <= x <= UNIT_PRICE_MAX_CENTS
  type TaxRateBps = x: int | 0 <= x <= TAX_RATE_MAX_BPS
  type InvoiceUsd = x: int | 0 <= x <= INVOICE_USD_MAX_CENTS

  datatype LineItem = LineItem(sku: string, unitPrice: UnitPrice, qty: Qty)
  datatype InvoiceTotals = InvoiceTotals(subtotal: InvoiceUsd, tax: InvoiceUsd, grandTotal: InvoiceUsd)

  function RoundHalfEvenDiv(num: int, den: int): int
    requires num >= 0 && den > 0
  {
    var q := num / den;
    var r := num % den;
    if r * 2 < den then q
    else if r * 2 > den then q + 1
    else if q % 2 == 0 then q else q + 1
  }

  function SumSubtotals(items: seq<LineItem>): int {
    if |items| == 0 then 0
    else SumSubtotals(items[..|items| - 1]) + items[|items| - 1].unitPrice * items[|items| - 1].qty
  }

  method ComputeTotals(items: seq<LineItem>, taxRateBps: TaxRateBps) returns (t: InvoiceTotals)
    requires |items| <= MAX_ITEMS
    ensures t.subtotal == SumSubtotals(items)
    ensures t.tax == RoundHalfEvenDiv(t.subtotal * taxRateBps, 10_000)
    ensures t.grandTotal == t.subtotal + t.tax
  {
    var subtotal: int := 0;
    var i: int := 0;
    while i < |items|
      invariant 0 <= i <= |items|
      invariant subtotal == SumSubtotals(items[..i])
    {
      subtotal := subtotal + items[i].unitPrice * items[i].qty;
      i := i + 1;
    }
    var tax := (((subtotal as real) * (taxRateBps as real)) / 10000.0).Floor;
    return InvoiceTotals(subtotal, tax, subtotal + tax);
  }
}
