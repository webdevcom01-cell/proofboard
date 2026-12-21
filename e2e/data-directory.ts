/**
 * Holds the temporary data directory of one Playwright run. It is a variable
 * and not a constant because Playwright loads the config again in each worker.
 */
export const E2E_DATA_DIRECTORY_VARIABLE = "PROOFBOARD_E2E_DATA_DIR";
