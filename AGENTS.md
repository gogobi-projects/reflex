# Reflex engineering

Codex owns architecture, creative direction, interface decisions, integration review and acceptance. Delegate routine implementation, fixes and verification to available Antigravity workers. Check actual capabilities first. Record worker assignments and any necessary exceptions in docs/SWARM_STATUS.md. Return defects to the original owner with a reproducible case.

- Read docs/TASKS.md and docs/CONTRACTS.md before changing boundaries. Coordinate any edits to apps/mobile/src/types.ts. Use separate file ownership for concurrent work.
- The phone owns scheduling. Use ts-fsrs through the existing scheduler. Preserve source provenance, prior reviews and user decisions through import and migration.
- Never upload learning content to inference services, modify original notes or commit secrets, live study databases or user exports. Test with synthetic or authorized material.
- Use npm.cmd on Windows, uv for the companion and scripts/check.ps1 -IosExport for acceptance. See docs/TESTING.md. Report measured results separately from physical iPhone checks.
- Keep native extension work isolated from the Expo Go application. Do not publish, purchase, or sign builds without authorization.
