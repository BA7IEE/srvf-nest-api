import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn } from 'class-validator';
import { OmittableOnly } from '../../../common/decorators/omittable-only.decorator';
import { REGISTRATION_GRADES } from '../activity-registration-grade';

export function RegistrationGrades(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: () => [String],
      maxItems: REGISTRATION_GRADES.length,
      uniqueItems: true,
      description:
        '队员等级限制。空数组表示不限，编辑时省略则保留原值。可选 volunteer、reserve、level-1 至 level-7。',
    }),
    OmittableOnly(),
    IsArray(),
    ArrayUnique(),
    ArrayMaxSize(REGISTRATION_GRADES.length),
    IsIn(REGISTRATION_GRADES, { each: true }),
  );
}
