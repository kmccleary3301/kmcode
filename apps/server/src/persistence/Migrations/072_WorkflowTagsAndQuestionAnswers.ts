import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`;
  yield* sql`ALTER TABLE workflow_mail ADD COLUMN sender_json TEXT`;
});
