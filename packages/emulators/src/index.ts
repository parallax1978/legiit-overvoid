/**
 * Emulators for tests and simulation only. They implement documented provider API shapes and keep ledgers of
 * every request; the environment identity refuses emulator hosts in production.
 */
export * from "./router";
export * from "./x";
export * from "./model-double";
