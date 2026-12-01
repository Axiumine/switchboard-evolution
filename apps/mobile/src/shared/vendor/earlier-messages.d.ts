// Copied from packages/shared/earlier-messages.d.ts by scripts/sync-shared.mjs.
// Do not edit: change it in packages/shared and run npm run sync-shared.

// Types for earlier-messages.js, next to this file. Only what the mobile app uses.

export function earlierChoices(earlier: number): number[];
export function earlierChoiceAt(choices: number[], up: number): number | null;
export function earlierLabel(count: number): string;
