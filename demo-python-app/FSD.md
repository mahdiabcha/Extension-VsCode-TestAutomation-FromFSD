# Feature: Authentication & Validation (Demo)

## Module: src.validation

### REQ-01: Password minimum length
- Rule: password must be at least 8 characters
- Edge cases:
  - empty string
  - exactly 7 chars
  - exactly 8 chars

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
- Rule: user must be at least 18 years old
- Edge cases:
  - 18
  - 17
  - negative age

## Module: src.auth


### REQ-06: Login succeeds with correct credentials
- Rule: login returns true if email exists and password matches

### REQ-07: Login fails with wrong password
- Rule: login returns false if email exists but password mismatches
