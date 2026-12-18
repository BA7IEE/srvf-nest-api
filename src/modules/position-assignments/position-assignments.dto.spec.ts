import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PagePositionAssignmentsQueryDto } from './position-assignments.dto';

describe('effectiveOnly query filter', () => {
  it.each([
    [{}, undefined],
    [{ effectiveOnly: 'true' }, true],
    [{ effectiveOnly: 'false' }, false],
    [{ effectiveOnly: false }, false],
  ] as const)('accepts %j', (data, expected) => {
    const value = plainToInstance(PagePositionAssignmentsQueryDto, data);
    expect(validateSync(value)).toEqual([]);
    expect(value.effectiveOnly).toBe(expected);
  });
  it.each([null, 'yes', 'null', ''])('rejects %j', (effectiveOnly) => {
    const value = plainToInstance(PagePositionAssignmentsQueryDto, { effectiveOnly });
    expect(validateSync(value).map((error) => error.property)).toEqual(['effectiveOnly']);
  });
});
