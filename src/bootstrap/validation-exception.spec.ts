import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { validationException } from './validation-exception';

class Example {
  @IsString()
  @MaxLength(6)
  @IsNotEmpty()
  title!: string;

  @IsIn(['private_option', 'public_option'])
  status!: string;
}

describe('全局表单提示', () => {
  it('保留 400 和消息数组，不回显原值、额外字段、校验规则或枚举', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationException,
    });
    const error: unknown = await pipe
      .transform(
        { title: 'private_value', status: 'unavailable', internalKey: true },
        { type: 'body', metatype: Example },
      )
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(BadRequestException);
    if (!(error instanceof BadRequestException)) throw new Error('应当拒绝本次提交');
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      message: [
        '提交的内容中有多余信息，请刷新页面后重试',
        '标题最多可填 6 个字符',
        '状态选项无效，请重新选择',
      ],
    });
  });
  it('嵌套数组采用上级中文名称，多条相同错误只显示一次', () => {
    const error = validationException([
      {
        property: 'activityIds',
        children: ['0', '1'].map((property) => ({
          property,
          value: 42,
          constraints: { isString: 'must be a string' },
        })),
      },
    ]);
    expect(error.getResponse()).toMatchObject({ message: ['活动列表格式有误，请检查后重试'] });
  });
  it('保留中文业务提示，未知规则和未知字段不回显', () => {
    expect(
      validationException([
        { property: 'contacts', constraints: { arrayMinSize: '紧急联系人至少需要 2 位' } },
        { property: '__proto__', constraints: { unknown: 'internal error' } },
      ]).getResponse(),
    ).toMatchObject({ message: ['紧急联系人至少需要 2 位', '填写的内容格式有误，请检查后重试'] });
    expect(validationException([]).getResponse()).toMatchObject({
      message: ['请检查填写的内容后重试'],
    });
  });
});
