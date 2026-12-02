"""Small text helpers."""
import re


def slugify(text: str) -> str:
    """Lowercase, keep letters and digits, join words with hyphens: 'Hello, World!' -> 'hello-world'."""
    return "-".join(re.findall(r"[a-z0-9]+", text.lower()))


def is_palindrome(text: str) -> bool:
    """True if the letters and digits read the same both ways, ignoring case."""
    chars = [c for c in text.lower() if c.isalnum()]
    return chars == chars[::-1]


def word_count(text: str) -> int:
    return len(text.split())
