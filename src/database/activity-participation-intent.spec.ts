import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  currentMigrationInventory,
  historicalMigrationSources,
} from '../../test/helpers/migration-inventory';

const name = '20261230031000_activity_participation_intent_and_recruitment';
const fields = ['ownerParticipationIntent', 'recruitmentModeCode', 'recruitmentTargets'];

describe('普通活动的本人选择和初发招募只留存于内部列', () => {
  it('按原始 178 份迁移的顺序与校验值追加，不改历史输入', () => {
    const current = currentMigrationInventory();
    const prior = historicalMigrationSources(current, '20261225030000_member_account_grant_item');
    expect(prior).toHaveLength(178);
    expect(createHash('sha256').update(JSON.stringify(prior)).digest('hex')).toBe(
      '09feeca76e5414f6f358718851b9f3b0f618ca633f8400df343808c30cc643b9',
    );
    expect(current.names[178]).toBe(name);
    const sql = readFileSync(join('prisma', 'migrations', name, 'migration.sql'), 'utf8');
    expect(sql.match(/ALTER TABLE [^\n]+/g)).toEqual([
      'ALTER TABLE "Activity"',
      'ALTER TABLE "activity_publish_reviews"',
    ]);
    expect(sql.match(/ADD COLUMN "[^"]+" \w+/g)).toEqual([
      'ADD COLUMN "ownerParticipationIntent" JSONB',
      'ADD COLUMN "recruitmentModeCode" TEXT',
      'ADD COLUMN "recruitmentTargets" JSONB',
    ]);
    expect(sql.match(/ADD CONSTRAINT \w+/g)).toEqual([
      'ADD CONSTRAINT activity_owner_participation_intent_check',
      'ADD CONSTRAINT activity_publish_reviews_recruitment_check',
    ]);
    expect(sql.replace(/--[^\n]*/g, '')).not.toMatch(
      /\b(?:DEFAULT|CREATE|DROP|ALTER COLUMN|DELETE|UPDATE|INSERT|TRUNCATE|GRANT|REVOKE|ordinaryFlowVersion)\b/i,
    );
  });

  it('三个字段可空，未启用前不进 Prisma 默认投影或输入', () => {
    const schema = readFileSync(join('prisma', 'schema.prisma'), 'utf8');
    for (const [model, names] of [
      ['Activity', [fields[0]]],
      ['ActivityPublishReview', fields.slice(1)],
    ] as const) {
      const body = schema.split('model ' + model + ' {')[1].split('\n}')[0];
      const generated = Prisma.dmmf.datamodel.models.find((m) => m.name === model);
      expect(generated?.fields.map((f) => f.name)).toContain('id');
      for (const key of names) {
        const type = key === 'recruitmentModeCode' ? 'String' : 'Json';
        expect(body.split('\n').map((line) => line.trim().split(/\s+/))).toContainEqual([
          key,
          type + '?',
          '@ignore',
        ]);
        expect(generated?.fields.map((f) => f.name)).not.toContain(key);
      }
    }
  });
});
