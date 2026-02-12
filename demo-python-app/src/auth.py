from dataclasses import dataclass
from typing import Dict

from src.validation import validate_email, validate_password, validate_age


@dataclass
class User:
    email: str
    password: str
    age: int


class UserStore:
    def __init__(self):
        self.users: Dict[str, User] = {}

    def exists(self, email: str) -> bool:
        return email in self.users

    def add(self, email: str, password: str, age: int) -> bool:
        if self.exists(email):
            return False
        self.users[email] = User(email=email, password=password, age=age)
        return True

    def check_password(self, email: str, password: str) -> bool:
        if not self.exists(email):
            return False
        return self.users[email].password == password

    # ✅ AJOUT: méthodes attendues par tests/test_auth.py
    def register_user(self, email: str, password: str, age: int) -> bool:
        if not validate_email(email):
            return False
        if not validate_password(password):
            return False
        if not validate_age(age):
            return False
        if self.exists(email):
            return False
        return self.add(email, password, age)

    def login(self, email: str, password: str) -> bool:
        if not self.exists(email):
            return False
        return self.check_password(email, password)


def register_user(store: UserStore, email: str, password: str, age: int) -> bool:
    return store.register_user(email, password, age)

def login(store: UserStore, email: str, password: str) -> bool:
    return store.login(email, password)
