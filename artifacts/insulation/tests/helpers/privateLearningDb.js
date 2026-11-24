import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import worker from "../../worker/index.js";

// Real SQLite in memory only: never opens Wrangler's local files or a D1 account.
export async function privateLearningDb({ storage = true } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(await readFile(new URL("../../worker/migrations/0001_initial.sql",import.meta.url),"utf8"));
  db.exec(await readFile(new URL("../../worker/migrations/0002_login_rate_limits.sql",import.meta.url),"utf8"));
  if (storage) db.exec(await readFile(new URL("../../worker/pending-migrations/0003_user_correction_learning.sql",import.meta.url),"utf8"));
  for (const [id,role] of [["owner-a","member"],["owner-b","admin"]]) {
    db.prepare("INSERT INTO users VALUES (?,?,?,?,?,?,?)")
      .run(id,`${id}@test.invalid`,id,"not-a-real-hash","test-only-salt",role,"2026-01-01");
    db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)").run(
      `session-${id}`,id,createHash("sha256").update(`test-${id}`).digest("base64url"),"2100-01-01","2026-01-01"
    );
  }
  db.prepare("INSERT INTO jobs (id,name,created_by,created_at,updated_at) VALUES ('shared-job','Test only','owner-a','2026-01-01','2026-01-01')").run();
  for (const [user,permission] of [["owner-a","owner"],["owner-b","editor"]]) {
    db.prepare("INSERT INTO job_members VALUES (?,?,?)").run("shared-job",user,permission);
  }
  const queries = [];
  const statement = (sql,values = []) => ({
    bind(...bound) { return statement(sql,bound); },
    async first() { queries.push(sql); return db.prepare(sql).get(...values) || null; },
    async all() { queries.push(sql); return {results:db.prepare(sql).all(...values)}; },
    async run() {
      queries.push(sql);
      const result = db.prepare(sql).run(...values);
      return {success:true,meta:{changes:Number(result.changes)}};
    }
  });
  const env = {
    OPENAI_API_KEY:"mock-only-no-real-key",
    DB:{
      prepare:sql=>statement(sql),
      async batch(statements) {
        db.exec("BEGIN");
        try {
          const results = [];
          for (const query of statements) results.push(await query.run());
          db.exec("COMMIT");
          return results;
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      }
    }
  };
  return {
    db,env,queries,
    async request(path,{user="owner-a",method="GET",body,origin="https://takeoff.test"} = {}) {
      const response = await worker.fetch(new Request(`https://takeoff.test${path}`,{
        method,headers:{
          ...(user ? {Cookie:`takeoff_session=test-${user}`} : {}),
          ...(method!=="GET" ? {Origin:origin,"Content-Type":"application/json"} : {})
        },...(body!==undefined ? {body:JSON.stringify(body)} : {})
      }),env);
      return {status:response.status,data:await response.json()};
    }
  };
}
