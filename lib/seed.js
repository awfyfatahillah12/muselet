'use strict';

// Muselet — a tiny personal agent that lives on your Fly Sprite. Built
// for Fly.io Hack-mas (Dec 26 - Jan 1): a personal agent on a Sprite,
// using a Sprites connector, ringing in the new year with your memories,
// tasks, and plans actually remembered.
//
// Muselet is a brand-new agent for anyone: she starts EMPTY, with a
// first-run onboarding (she asks your name and what to remember). The
// fictional demo dataset below is generic, clearly labeled demo data, and
// only loads when explicitly requested ("load demo data").
//
// Dates are relative to today so the demo always has an overdue task, one
// due tomorrow, and early-January deadlines.

function isoOffset(days, base = new Date()) {
  // Anchor to the Asia/Jakarta calendar day so seed dates line up with
  // agent.today() regardless of the host timezone.
  const jakartaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(base);
  const d = new Date(jakartaToday + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function demoData(now = new Date()) {
  return {
    app: 'muselet',
    demo: true,
    ownerName: 'Alex',
    people: [
      { id: 'leo', name: 'Leo', relation: 'nephew', doNotContact: false, rule: null },
      { id: 'sara', name: 'Sara', relation: 'friend', doNotContact: false, rule: null },
      { id: 'daniel', name: 'Daniel', relation: 'friend', doNotContact: false, rule: null },
      { id: 'mom', name: 'Mom', relation: 'mother', doNotContact: false, rule: 'Sunday calls are sacred — never draft a reminder to Mom about them, just call her.' },
      { id: 'dad', name: 'Dad', relation: 'father', doNotContact: false, rule: 'Ask first before drafting anything to Dad — he hates reminders and reads them as criticism.' },
      { id: 'priya', name: 'Priya', relation: 'boss', doNotContact: false, rule: 'Ask first: never draft an apology to Priya without showing it to me — the approval gate is not optional with work.' },
      { id: 'uncle-ray', name: 'Uncle Ray', relation: 'uncle', doNotContact: true, rule: 'Do not contact Uncle Ray. Family boundary, set in November, no exceptions for holidays.' },
    ],
    memories: [
      { id: 'm-leo', category: 'person', personId: 'leo', text: 'My nephew Leo turns five in January and loves dinosaurs — the building set, not another sweater.', createdAt: isoOffset(-12, now) },
      { id: 'm-flights', category: 'preference', personId: null, text: 'I prefer morning flights, aisle seat, and I would rather arrive a day early than take a red-eye.', createdAt: isoOffset(-30, now) },
      { id: 'm-sara-allergy', category: 'person', personId: 'sara', text: 'Sara is allergic to peanuts — seriously allergic, check every menu and gift box.', createdAt: isoOffset(-45, now) },
      { id: 'm-sara-bakery', category: 'fact', personId: 'sara', text: 'Sara opens her bakery in January and cannot print menus without the logo files I promised her.', createdAt: isoOffset(-9, now) },
      { id: 'm-mom', category: 'preference', personId: 'mom', text: 'Call Mom on Sundays, properly, not from the car. She pretends short calls are fine. They are not fine.', createdAt: isoOffset(-4, now) },
      { id: 'm-resolution-run', category: 'promise', personId: null, text: 'New Year resolution, made during Hack-mas: run three mornings a week through January, shoes by the door.', createdAt: isoOffset(-2, now) },
      { id: 'm-coffee', category: 'preference', personId: null, text: 'Coffee: black, no sugar, and decaf after 4pm or sleep is ruined.', createdAt: isoOffset(-60, now) },
      { id: 'm-camera', category: 'note', personId: 'daniel', text: 'Daniel lent me his camera for the coast trip; he needs it back charged, memory card wiped, for his sister\'s recital.', createdAt: isoOffset(-16, now) },
    ],
    tasks: [
      { id: 't-camera', title: 'Return Daniel\'s borrowed camera, charged, memory card wiped', due: isoOffset(-2, now), status: 'open', createdAt: isoOffset(-16, now) },
      { id: 't-leo-gift', title: 'Buy Leo\'s birthday gift (dinosaur building set)', due: isoOffset(1, now), status: 'open', createdAt: isoOffset(-12, now) },
      { id: 't-priya-report', title: 'Send Priya the quarterly report summary', due: isoOffset(2, now), status: 'open', createdAt: isoOffset(-6, now) },
      { id: 't-sara-logo', title: 'Finish Sara\'s bakery logo and send the final files', due: isoOffset(3, now), status: 'open', createdAt: isoOffset(-9, now) },
      { id: 't-marcus', title: 'Pay Marcus back the $60 train ticket loan — start the year owing nobody', due: isoOffset(5, now), status: 'open', createdAt: isoOffset(-20, now) },
      { id: 't-run-checkin', title: 'New Year resolution check-in: three runs this week?', due: isoOffset(7, now), status: 'open', createdAt: isoOffset(-2, now) },
      { id: 't-plants', title: 'Water Rosa\'s plants while she visits her daughter', due: isoOffset(-1, now), status: 'done', createdAt: isoOffset(-8, now), completedAt: isoOffset(-1, now) },
    ],
    drafts: [],
    journal: [
      { id: 'j-seed-1', date: isoOffset(-1, now), type: 'task-done', text: 'Done: watered Rosa\'s plants. The fern lives.' },
      { id: 'j-seed-2', date: isoOffset(-2, now), type: 'memory', text: 'Hack-mas resolution remembered: run three mornings a week through January.' },
    ],
  };
}

// Fresh start: no people, no memories, no tasks. Muselet knows nobody
// until her human introduces themselves.
function seedData() {
  return {
    app: 'muselet',
    demo: false,
    ownerName: null,
    people: [],
    memories: [],
    tasks: [],
    drafts: [],
    journal: [],
  };
}

module.exports = { seedData, demoData, isoOffset };
