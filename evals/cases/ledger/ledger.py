"""A small ledger: accounts with balances, an overdraft limit, transfers, interest and statements."""

from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

CENT = Decimal("0.01")


class InsufficientFunds(Exception):
    pass


@dataclass
class Transaction:
    kind: str
    amount: Decimal
    on: date
    memo: str = ""


@dataclass
class Account:
    owner: str
    balance: Decimal = Decimal("0")
    overdraft_limit: Decimal = Decimal("0")
    history: list[Transaction] = field(default_factory=list)

    def deposit(self, amount, on=None, memo=""):
        amount = Decimal(str(amount))
        if amount <= 0:
            raise ValueError("deposit must be positive")
        self.balance += amount
        self.history.append(Transaction("deposit", amount, on or date.today(), memo))

    def withdraw(self, amount, on=None, memo=""):
        amount = Decimal(str(amount))
        if amount <= 0:
            raise ValueError("withdrawal must be positive")
        if self.balance - amount < -self.overdraft_limit:
            raise InsufficientFunds(f"{self.owner} cannot withdraw {amount}")
        self.balance -= amount
        self.history.append(Transaction("withdrawal", amount, on or date.today(), memo))

    def statement(self, start, end):
        """Transactions from start to end, both days included, oldest first."""
        if start > end:
            raise ValueError("start must not be after end")
        return sorted((t for t in self.history if start <= t.on <= end), key=lambda t: t.on)


def transfer(src, dst, amount, on=None):
    """Move money between accounts; if the deposit fails, the withdrawal is undone."""
    src.withdraw(amount, on, memo=f"to {dst.owner}")
    try:
        dst.deposit(amount, on, memo=f"from {src.owner}")
    except Exception:
        src.balance += Decimal(str(amount))
        src.history.pop()
        raise


def apply_interest(account, annual_rate, days, on=None):
    """Simple interest on a positive balance, rounded to the cent. Returns the interest paid."""
    if account.balance <= 0 or days <= 0:
        return Decimal("0.00")
    interest = (account.balance * Decimal(str(annual_rate)) * days / 365).quantize(CENT, rounding=ROUND_HALF_UP)
    if interest > 0:
        account.deposit(interest, on, memo="interest")
    return interest
