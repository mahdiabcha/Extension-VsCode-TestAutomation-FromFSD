# SpecGuard Drift Report

- Generated at: 2026-02-12T10:02:17.532Z

## Drift summary

### Added
- (none)

### Changed
- REQ-04: **BEFORE** "user must be at least 18 years old" → **AFTER** "user must be at least 21 years old"

### Removed
- REQ-01: Password minimum length

## Expected code changes (recommendations)
- REQ-04: `src/validation.py::validate_age` → Update the function to return False or raise a validation error if the age is less than 21 or a negative value.

✅ Status: Ready to rerun after code update
