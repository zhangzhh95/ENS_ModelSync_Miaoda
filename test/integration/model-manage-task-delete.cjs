const assert = require('node:assert/strict');
const { PGlite } = require('../../.tools/model-manage-validation/node_modules/@electric-sql/pglite');
const { PgDialect } = require('../../node_modules/drizzle-orm/pg-core');
const { ModelSyncService } = require('../../dist/server/modules/model-sync/model-sync.service');

async function main() {
  const db = new PGlite();
  const dialect = new PgDialect();
  const owner = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  await db.exec(`
    CREATE TABLE ms_model_manage_components (
      id uuid PRIMARY KEY, owner_user_id uuid NOT NULL, parent_component_id uuid, name text
    );
    CREATE TABLE ms_model_manage_masters (
      id uuid PRIMARY KEY, owner_user_id uuid NOT NULL, model_number text
    );
    CREATE TABLE ms_model_manage_nodes (
      id uuid PRIMARY KEY, owner_user_id uuid NOT NULL,
      component_id uuid REFERENCES ms_model_manage_components(id),
      master_id uuid REFERENCES ms_model_manage_masters(id), is_master_node boolean
    );
    CREATE TABLE ms_number_batches (id integer PRIMARY KEY);
    INSERT INTO ms_number_batches VALUES (1);
  `);
  const service = Object.create(ModelSyncService.prototype);
  service.ensureCurrentUser = async () => ({ id: owner });
  service.ensureModelManageSchema = async () => {};
  service.componentOwned = async (user, id) => (await db.query(
    'SELECT * FROM ms_model_manage_components WHERE id=$1 AND owner_user_id=$2', [id, user.id],
  )).rows[0];
  service.rows = async (query) => {
    const compiled = dialect.sqlToQuery(query);
    return (await db.query(compiled.sql, compiled.params)).rows;
  };
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const task = async (n, user = owner, parent = null) => {
    await db.query('INSERT INTO ms_model_manage_components VALUES ($1,$2,$3,$4)', [id(n), user, parent, `task-${n}`]);
    return id(n);
  };
  const master = async (n, user = owner) => {
    await db.query('INSERT INTO ms_model_manage_masters VALUES ($1,$2,$3)', [id(n), user, `P${n}`]);
    return id(n);
  };
  const node = async (n, component, masterId, isMaster = true, user = owner) => {
    await db.query('INSERT INTO ms_model_manage_nodes VALUES ($1,$2,$3,$4,$5)', [id(n), user, component, masterId, isMaster]);
  };
  const count = async (table) => Number((await db.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

  const empty = await task(1);
  assert.deepEqual(await service.deleteModelManageComponent({}, empty), {
    ok: true, deletedComponentIds: [empty], deletedNodes: 0,
  });
  console.log('PASS: empty task deletion');

  const parent = await task(2);
  const child = await task(3, owner, parent);
  const firstMaster = await master(10);
  await node(20, parent, firstMaster);
  await node(21, child, firstMaster, false);
  const removed = await service.deleteModelManageComponent({}, parent);
  assert.equal(removed.deletedNodes, 2);
  assert.deepEqual(new Set(removed.deletedComponentIds), new Set([parent, child]));
  assert.equal(await count('ms_model_manage_masters'), 0);
  assert.equal(await count('ms_model_manage_nodes'), 0);
  console.log('PASS: nonempty task and descendant task deletion with internal references');

  const protectedTask = await task(4);
  const outside = await task(5);
  const protectedMaster = await master(11);
  await node(22, protectedTask, protectedMaster);
  await node(23, outside, protectedMaster, false);
  await assert.rejects(service.deleteModelManageComponent({}, protectedTask), /其他任务块引用/);
  assert.equal(await count('ms_model_manage_components'), 2);
  assert.equal(await count('ms_model_manage_nodes'), 2);
  assert.equal(await count('ms_model_manage_masters'), 1);
  console.log('PASS: external reference blocks all deletion without partial changes');

  await service.deleteModelManageComponent({}, outside);
  assert.equal(await count('ms_model_manage_nodes'), 1);
  assert.equal(await count('ms_model_manage_masters'), 1);
  await service.deleteModelManageComponent({}, protectedTask);
  assert.equal(await count('ms_model_manage_masters'), 0);
  console.log('PASS: reference-only task preserves original master and allows later deletion');

  const foreign = await task(6, other);
  await assert.rejects(service.deleteModelManageComponent({}, foreign), /无权删除/);
  assert.equal(await count('ms_model_manage_components'), 1);
  assert.equal(await count('ms_number_batches'), 1);
  console.log('PASS: ownership enforced and allocated-number history preserved');
  await db.close();
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
