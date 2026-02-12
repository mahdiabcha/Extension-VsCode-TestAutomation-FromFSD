import re

def validate_password(password: str, min_length: int = 8, require_number: bool = True, require_upper: bool = False) -> bool:
    if password is None:
        return False
    if len(password) < min_length:
        return False
    if require_number and not any(ch.isdigit() for ch in password):
        return False
    if require_upper and not any(ch.isupper() for ch in password):
        return False
    return True

def validate_email(email: str) -> bool:
    if email is None:
        return False
    email = email.strip()
    # very simple email check for demo
    if "@" not in email:
        return False
    local, _, domain = email.partition("@")
    if not local or "." not in domain:
        return False
    return True

def validate_age(age: int, min_age: int = 18) -> bool:
    if age is None:
        return False
    if age < min_age:
        return False
    return True
