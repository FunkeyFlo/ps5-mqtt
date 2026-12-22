/** @type {import('ts-jest/dist/types').InitialOptionsTsJest} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["<rootDir>/image/**/*.image.test.ts"],
  transform: {
    "^.+\\.ts$": [
      "ts-jest",
      {
        tsconfig: "tsconfig.e2e.json",
      },
    ],
  },
  // Each test starts a container; under QEMU (arm64 images on an amd64 runner)
  // Node.js alone takes seconds to boot.
  testTimeout: 60000,
  collectCoverage: false,
}
