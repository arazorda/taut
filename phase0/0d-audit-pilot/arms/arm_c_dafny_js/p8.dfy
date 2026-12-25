module Inventory.Reserve {
  const UNITS_MAX: int := 1_000_000_000
  const VERSION_MAX: int := 1_000_000_000_000

  type Units = x: int | 0 <= x <= UNITS_MAX
  type Version = x: int | 0 <= x <= VERSION_MAX

  datatype StockRow = StockRow(available: Units, reserved: Units, version: Version)
  predicate ValidRow(r: StockRow) {
    r.available + r.reserved <= UNITS_MAX
  }

  datatype ReserveError =
    | VersionConflict(expected: Version, actual: Version)
    | InsufficientStock(available: Units, requested: Units)
    | VersionLimitExceeded

  datatype Outcome<T, E> = Ok(value: T) | Fail(error: E)

  method Reserve(row: StockRow, expectedVersion: Version, qty: Units)
    returns (res: Outcome<StockRow, ReserveError>)
    requires ValidRow(row) && qty > 0
    ensures res ==
      (if row.version != expectedVersion then Fail(VersionConflict(expectedVersion, row.version))
       else if row.available < qty then Fail(InsufficientStock(row.available, qty))
       else if row.version == VERSION_MAX then Fail(VersionLimitExceeded)
       else Ok(StockRow(row.available - qty, row.reserved + qty, row.version + 1)))
    ensures res.Ok? ==>
      ValidRow(res.value) &&
      res.value.available + res.value.reserved == row.available + row.reserved &&
      res.value.version == row.version + 1
  {
    if row.version != expectedVersion {
      return Fail(VersionConflict(expectedVersion, row.version));
    }
    if row.available < qty {
      return Fail(InsufficientStock(row.available, qty));
    }
    if row.version == VERSION_MAX {
      return Fail(VersionLimitExceeded);
    }
    return Ok(StockRow(row.available - qty, row.reserved + qty, row.version + 1));
  }
}
