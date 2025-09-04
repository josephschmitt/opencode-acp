#!/usr/bin/env node

// stdout is used to send messages to the client
// redirect everything else to stderr so it doesn't interfere with ACP
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = console.error;

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
  console.error("Stack trace:", reason instanceof Error ? reason.stack : reason);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught Exception:", error);
  console.error("Stack trace:", error.stack);
  process.exit(1);
});

import { runAcp } from "./opencode-agent.js";
runAcp();

// Keep process alive
process.stdin.resume();

