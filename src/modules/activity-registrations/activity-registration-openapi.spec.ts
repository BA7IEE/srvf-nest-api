import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import {
  ActivityRegistrationListItemDto,
  ActivityRegistrationResponseDto,
  AdminRegistrationExpandedMemberDto,
  AdminRegistrationListItemDto,
} from './activity-registrations.dto';

it('documents registration primitives and list-only waitlist position without starting the app', async () => {
  const moduleRef = await Test.createTestingModule({}).compile();
  const app = moduleRef.createNestApplication();
  try {
    const { components } = SwaggerModule.createDocument(app, new DocumentBuilder().build(), {
      extraModels: [
        ActivityRegistrationListItemDto,
        ActivityRegistrationResponseDto,
        AdminRegistrationExpandedMemberDto,
        AdminRegistrationListItemDto,
      ],
    });
    const schemas = components?.schemas ?? {};
    const nullableString = { type: 'string', nullable: true };
    const nullableDate = { ...nullableString, format: 'date-time' };
    const listFields = {
      memberNo: nullableString,
      memberRealName: nullableString,
      memberLabel: nullableString,
      reviewedAt: nullableDate,
      cancelledAt: nullableDate,
    };
    const expectations = [
      [ActivityRegistrationListItemDto.name, listFields],
      [AdminRegistrationListItemDto.name, { ...listFields, activityTitle: nullableString }],
      [AdminRegistrationExpandedMemberDto.name, { gradeCode: nullableString }],
      [
        ActivityRegistrationResponseDto.name,
        {
          reviewedBy: nullableString,
          reviewNote: nullableString,
          cancelledByUserId: nullableString,
          cancelReason: nullableString,
          reviewedAt: nullableDate,
          cancelledAt: nullableDate,
        },
      ],
    ] as const;

    for (const [name, fields] of expectations) {
      const schema = schemas[name];
      expect(schema).toMatchObject({ properties: fields });
      if (!schema || '$ref' in schema) throw new Error(`Missing concrete schema: ${name}`);
      for (const field of Object.keys(fields)) {
        expect(schema.required).not.toContain(field);
      }
    }
    for (const dto of [ActivityRegistrationListItemDto, AdminRegistrationListItemDto]) {
      const schema = expect(schemas[dto.name]);
      schema.toHaveProperty('required', expect.arrayContaining(['waitlistPosition']));
      schema.toMatchObject({
        properties: { waitlistPosition: { type: 'number', nullable: true } },
      });
    }
    expect(schemas[ActivityRegistrationResponseDto.name]).not.toHaveProperty(
      'properties.waitlistPosition',
    );
  } finally {
    await app.close();
  }
});
