import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  // 1. Crear roles base
  const rolePresidente = await prisma.role.upsert({
    where: { name: 'PRESIDENTE' },
    update: {},
    create: { name: 'PRESIDENTE' },
  });

  const roleConcejal = await prisma.role.upsert({
    where: { name: 'CONCEJAL' },
    update: {},
    create: { name: 'CONCEJAL' },
  });

  await prisma.role.upsert({
    where: { name: 'SECRETARIO' },
    update: {},
    create: { name: 'SECRETARIO' },
  });

  await prisma.role.upsert({
    where: { name: 'ADMIN' },
    update: {},
    create: { name: 'ADMIN' },
  });

  // 2. Hashear contraseñas con bcrypt
  const passwordLuis = await bcrypt.hash('presidente123', 10);
  const passwordGutierrez = await bcrypt.hash('mejor_contrasena', 10);

  const luis = await prisma.user.upsert({
    where: { email: 'luis@gmail.com' },
    update: {
      password: passwordLuis,
      name: 'Luis',
      roleId: rolePresidente.id,
    },
    create: {
      email: 'luis@gmail.com',
      password: passwordLuis,
      name: 'Luis',
      roleId: rolePresidente.id,
    },
  });

  const gutierrez = await prisma.user.upsert({
    where: { email: 'gutierrez@gmail.com' },
    update: {
      password: passwordGutierrez,
      name: 'Gutiérrez',
      roleId: roleConcejal.id,
    },
    create: {
      email: 'gutierrez@gmail.com',
      password: passwordGutierrez,
      name: 'Gutiérrez',
      roleId: roleConcejal.id,
    },
  });

  await prisma.session.create({
    data: {
      title: 'Sesión Ordinaria Concejo Municipal N° 01',
      status: 'ACTIVA',
      theme: 'Presupuesto y Obras Públicas',
    },
  });

  console.log('Seed completado:', { luis: luis.email, gutierrez: gutierrez.email });
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });