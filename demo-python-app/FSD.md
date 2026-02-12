# Feature: Authentication & Validation (Demo)

## Module: validation

### REQ-02: Password must contain a number
- Rule: password must include at least one digit
- Edge cases:
  - no digit
  - digit at start/end

### REQ-03: Email format must be valid
- Rule: email must contain "@" and a domain part with "."
- Edge cases:
  - missing "@"
  - missing domain
  - extra spaces

### REQ-04: Minimum age to register
- Rule: user must be at least 21 years old
- Edge cases:
  - 20
  - 21
  - negative age

## Module: auth

### REQ-05: Register rejects existing email
- Rule: cannot register if email already exists

### REQ-06: Login succeeds with correct credentials
- Rule: login returns true if email exists and password matches

### REQ-07: Login fails with wrong password
- Rule: login returns false if email exists but password mismatches
