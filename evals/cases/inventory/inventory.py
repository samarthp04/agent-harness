"""A tiny inventory that tracks stock per item."""


class Inventory:
    def __init__(self):
        self._stock: dict[str, int] = {}

    def add(self, item: str, qty: int) -> None:
        if qty <= 0:
            raise ValueError("quantity must be positive")
        self._stock[item] = self._stock.get(item, 0) + qty

    def remove(self, item: str, qty: int) -> None:
        if item not in self._stock:
            raise KeyError(item)
        if qty > self._stock[item]:
            raise ValueError("not enough stock")
        self._stock[item] -= qty

    def stock(self, item: str) -> int:
        return self._stock.get(item, 0)
