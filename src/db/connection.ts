import path from "node:path";
import Database from "better-sqlite3";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema";

export type DatabaseConnection = Database.Database;

const DATABASE_FILE_NAME = "proofboard.db";
const DATA_DIRECTORY_VARIABLE = "PROOFBOARD_DATA_DIR";

let sharedConnection: DatabaseConnection | undefined;

function applySchema(database: DatabaseConnection): void {
  const migrate = database.transaction(() => {
    const version = Number(database.pragma("user_version", { simple: true }));
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `The database has schema version ${version}, but this code knows only version ${SCHEMA_VERSION}. Run a newer Proof Board.`,
      );
    }
    if (version < SCHEMA_VERSION) {
      database.exec(SCHEMA_SQL);
      database.pragma(`user_version = ${SCHEMA_VERSION}`);
    }
  });
  // Immediate, so the version is read under the write lock and two processes
  // opening a new database cannot both apply the schema.
  migrate.immediate();
}

/**
 * Opens `proofboard.db` in an existing data directory and brings its schema up
 * to date. The directory is never created: a typo in the path must not start
 * an empty board somewhere else.
 */
export function openDatabase(dataDirectory: string): DatabaseConnection {
  let database: DatabaseConnection;
  try {
    database = new Database(path.join(dataDirectory, DATABASE_FILE_NAME));
  } catch (err) {
    throw new Error(
      `Cannot open ${DATABASE_FILE_NAME} in the data directory "${dataDirectory}". The directory must already exist and be writable.`,
      { cause: err },
    );
  }
  try {
    database.pragma("foreign_keys = ON");
    applySchema(database);
    return database;
  } catch (err) {
    database.close();
    throw err;
  }
}

function readDataDirectory(): string {
  const dataDirectory = process.env[DATA_DIRECTORY_VARIABLE];
  if (dataDirectory === undefined || dataDirectory.trim() === "") {
    throw new Error(
      `${DATA_DIRECTORY_VARIABLE} is not set. Set it to an existing directory that holds the board's data.`,
    );
  }
  return dataDirectory;
}

/**
 * Returns the connection shared by the whole process. The variable is read on
 * first use, never at import time, because `next build` imports this module.
 */
export function getDatabase(): DatabaseConnection {
  // Assigned only after a successful open, so a failed open is retried.
  sharedConnection ??= openDatabase(readDataDirectory());
  return sharedConnection;
}

/** Closes the shared connection, so the next `getDatabase` opens a new one. */
export function closeDatabase(): void {
  const connection = sharedConnection;
  sharedConnection = undefined;
  connection?.close();
}
