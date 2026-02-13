# SpecGuard Drift Report

- Generated at: 2026-02-13T15:53:40.640Z

## Drift summary

### Added
- (none)

### Changed
- REQ-04: **BEFORE** "user must be at least 21 years old" → **AFTER** "user must be at least 18 years old"

### Removed
- REQ-05: Register rejects existing email

## Expected code changes (recommendations)
- REQ-04: `src/validation.py::validate_age` → Implement logic to return True if age is 18 or greater, and False or raise an exception for ages less than 18 or negative values.

✅ Status: Ready to rerun after code update
