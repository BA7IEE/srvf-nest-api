import { PrismaClient } from '@prisma/client';
import { syncPositionPolicies } from '../prisma/seed';

async function run() {
  if (process.argv.slice(2).join(' ') !== '--apply' || !process.env.DATABASE_URL)
    throw new Error('请核对目标数据库并显式指定 --apply');
  const prisma = new PrismaClient();
  try {
    await syncPositionPolicies(prisma);
    console.log('已核对四个职务的 TREE 发布审核策略。');
  } finally {
    await prisma.$disconnect();
  }
}

void run().catch(() => {
  console.error('未完成策略同步，请核对数据库、职务、角色权限与既有策略。');
  process.exitCode = 1;
});
