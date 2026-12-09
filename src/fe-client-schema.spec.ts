import { tsType } from '../scripts/generate-fe-client';

const position = { $ref: '#/components/schemas/PositionDto' };

describe('FE client allOf mapping', () => {
  it('retains null and collects the referenced schema', () => {
    const used = new Set<string>();
    expect(tsType({ allOf: [position], nullable: true }, used)).toBe('(PositionDto | null)');
    expect(used).toEqual(new Set(['PositionDto']));
  });

  it.each([undefined, false])('does not add null when nullable is %s', (nullable) => {
    expect(tsType({ allOf: [position], nullable }, new Set())).toBe('PositionDto');
  });

  it('allows null for the whole intersection, not only its last constituent', () => {
    const schema = {
      allOf: [position],
      properties: { rank: { type: 'integer' } },
      required: ['rank'],
      nullable: true,
    };
    expect(tsType(schema, new Set())).toBe('(PositionDto & { "rank": number } | null)');
    expect(tsType({ type: 'array', items: schema }, new Set())).toBe(
      '(PositionDto & { "rank": number } | null)[]',
    );
  });

  it('leaves an unmappable intersection as unknown', () => {
    expect(tsType({ allOf: [{}], nullable: true }, new Set())).toBe('unknown');
  });
});
