import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('mfa_recovery_code', (table) => {
    table.uuid('id').primary().notNullable()
    table.uuid('userId').notNullable().references('id').inTable('user').onDelete('CASCADE')
    table.text('codeHash').notNullable()
    table.timestamp('createdAt', { useTz: true }).notNullable()

    table.index(['userId'])
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('mfa_recovery_code')
}
