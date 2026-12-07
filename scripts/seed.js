'use strict';
// Наполнение базы демо-данными для показа и ручной проверки приложения.
//
// Сам набор живёт в server/lib/demoData.js — его же использует демо-режим сервера
// (DEMO_MODE=1: автозаполнение пустой базы при старте и кнопка «Заполнить
// демо-данными» в панели коуча). Здесь только запуск и вывод в консоль.
//
// Запуск: npm run seed

const demo = require('../server/lib/demoData');

function main() {
  const coach = demo.ensureDemoCoach();
  console.log(coach.created
    ? `Создан демо-коуч: ${coach.email}`
    : `Коуч в базе: ${coach.email}`);

  const result = demo.seedDemoForCoach(coach.id);
  console.log(result.created
    ? 'Демо-данные созданы: 2 клиента, привычки, отметки, чат, обратная связь.'
    : `Демо-данные не добавлялись: ${result.reason}.`);

  console.log('\nВход (пароль одинаковый во всех демо-доступах):');
  for (const a of demo.demoAccounts()) {
    const role = a.role === 'coach' ? 'коуч   ' : 'клиент ';
    console.log(`  ${role} ${a.email} / ${a.password}`);
  }
}

main();
