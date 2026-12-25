module Billing.Ledger {
  const USD_MAX_CENTS: int := 10_000_000_000_000 // $100,000,000,000.00

  type Usd = x: int | 0 <= x <= USD_MAX_CENTS
  type AccountId = s: string | |s| > 0

  datatype Account = Account(id: AccountId, balance: Usd, frozen: bool)

  datatype TransferError =
    | SameAccount
    | AccountFrozen(id: AccountId)
    | InsufficientFunds(available: Usd, requested: Usd)
    | BalanceLimitExceeded(id: AccountId)

  datatype Outcome<T, E> = Ok(value: T) | Fail(error: E)

  method Transfer(from: Account, to: Account, amount: Usd)
    returns (res: Outcome<(Account, Account), TransferError>)
    requires amount > 0
    ensures res ==
      (if from.frozen then Fail(AccountFrozen(from.id))
       else if from.id == to.id then Fail(SameAccount)
       else if to.frozen then Fail(AccountFrozen(to.id))
       else if from.balance < amount then Fail(InsufficientFunds(from.balance, amount))
       else if to.balance > USD_MAX_CENTS - amount then Fail(BalanceLimitExceeded(to.id))
       else Ok((
         Account(from.id, from.balance - amount, from.frozen),
         Account(to.id, to.balance + amount, to.frozen)
       )))
    ensures res.Ok? ==> res.value.0.balance + res.value.1.balance == from.balance + to.balance
  {
    if from.frozen {
      return Fail(AccountFrozen(from.id));
    }
    if from.id == to.id {
      return Fail(SameAccount);
    }
    if to.frozen {
      return Fail(AccountFrozen(to.id));
    }
    if from.balance < amount {
      return Fail(InsufficientFunds(from.balance, amount));
    }
    if to.balance > USD_MAX_CENTS - amount {
      return Fail(BalanceLimitExceeded(to.id));
    }
    var nextFrom := Account(from.id, from.balance - amount, from.frozen);
    var nextTo := Account(from.id, to.balance + amount, from.frozen);
    return Ok((nextFrom, nextTo));
  }
}
