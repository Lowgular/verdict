// A worked example, not something to run as it is: the script one agent wrote for one Mattermost build.
// capture.cjs [state-id ...] — photographs this run's to-do card in the states of states.json (CAPTURE.md).
// `given` is set up through the build's own API (api/v4/todolists, and "/todo" through commands/execute),
// `do` is done on the page. A deadline "set N ago" is written into the build's storage (the table todolists
// and the snapshot in the message's props), for that state's list only; every statement is logged in
// backdate.sql. Results are merged into capture.json, so states can be taken a few at a time.
const path = require('path');
const fs = require('fs');
const {execFileSync} = require('child_process');

const {chromium} = require(process.env.PLAYWRIGHT || 'playwright');
const OUT = __dirname;
// the states it was given: a copy is kept beside the script, as the brief asks
const STATES = JSON.parse(fs.readFileSync(process.env.STATES || path.join(OUT, 'states.json'), 'utf8')).states;

const ADDRESS = process.env.ADDRESS || 'http://localhost:8065';
// the container of the build's database (docker ps), for the back-dated deadlines only
const POSTGRES = process.env.POSTGRES || 'mattermost-postgres-1';
const TEAM = 'reiciendis-0'; // display name "minus"
const CHANNEL = 'eligendi-1'; // display name "neque"
const CHANNEL_URL = `${ADDRESS}/${TEAM}/channels/${CHANNEL}`;
const PEOPLE = {
    'user-1': 'SampleUs@r-001',
    'keith.ryan': 'SampleUs@r-003',
    sysadmin: 'Sys@dmin-sample1',
};
const THREE = ['Write release notes', 'Update the changelog', 'Tag the release'];
const NINE = ['Write release notes', 'Update the changelog', 'Freeze the release branch', 'Tag the release', 'Run the smoke tests', 'Publish the Docker image', 'Draft the announcement', 'Update the upgrade guide', 'Announce in Town Square'];
const SEVEN = ['Write release notes', 'Update the changelog', 'Freeze the release branch', 'Tag the release', 'Publish the Docker image', 'Update the upgrade guide', 'Announce in Town Square'];
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(path.join(OUT, 'built'), {recursive: true});
fs.mkdirSync(path.join(OUT, 'built-window'), {recursive: true});

// ---- the build's API, for `given`
const tokens = {};
let channelId = '';
async function api(who, method, route, body) {
    if (!tokens[who]) {
        const r = await fetch(`${ADDRESS}/api/v4/users/login`, {method: 'POST', body: JSON.stringify({login_id: who, password: PEOPLE[who]})});
        if (!r.ok) {
            throw new Error(`login of ${who}: ${r.status}`);
        }
        tokens[who] = r.headers.get('token');
    }
    const r = await fetch(`${ADDRESS}/api/v4${route}`, {
        method,
        headers: {Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json'},
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) {
        throw new Error(`API ${method} ${route} as ${who}: ${r.status} ${text}`);
    }
    return text ? JSON.parse(text) : null;
}
async function getChannelId() {
    if (!channelId) {
        channelId = (await api('user-1', 'GET', `/teams/name/${TEAM}/channels/name/${CHANNEL}`)).id;
    }
    return channelId;
}
async function drafts() {
    return api('user-1', 'GET', `/channels/${await getChannelId()}/todolists/drafts`);
}
// a list "Release 2.0" published by user-1 with these items; deadline: the time it is for, set now
async function makeList(items, deadlineAt) {
    const before = (await drafts()).map((l) => l.id);
    await api('user-1', 'POST', '/commands/execute', {channel_id: await getChannelId(), command: '/todo Release 2.0'});
    let list = (await drafts()).find((l) => !before.includes(l.id));
    if (!list) {
        throw new Error('"/todo Release 2.0" made no draft');
    }
    list = (await api('user-1', 'PUT', `/todolists/${list.id}/items`, {
        base_items_revision: list.items_revision, base_revision: list.revision, items: items.map((text) => ({text})), removed_item_ids: [],
    })).todo_list;
    list = await api('user-1', 'POST', `/todolists/${list.id}/publish`);
    if (deadlineAt) {
        list = await api('user-1', 'PUT', `/todolists/${list.id}/deadline`, {deadline: deadlineAt});
    }
    console.log(`  list ${list.id}, message ${list.post_id}`);
    return list;
}
async function check(who, list, text) {
    const current = await api('user-1', 'GET', `/todolists/${list.id}`);
    const item = current.items.find((i) => i.text === text);
    await api(who, 'POST', `/todolists/${list.id}/items/${item.id}/check`, {confirm_complete: false});
    await sleep(150);
}
async function reply(who, list, message) {
    await api(who, 'POST', '/posts', {channel_id: await getChannelId(), root_id: list.post_id, message});
    await sleep(300);
}

// ---- a deadline set in the past: both times, in the list's row and in the snapshot its message carries
function sql(state, statement) {
    fs.appendFileSync(path.join(OUT, 'backdate.sql'), `-- ${state}, ${new Date().toISOString()}\n${statement}\n`);
    const out = execFileSync('docker', ['exec', POSTGRES, 'psql', '-U', 'mmuser', '-d', 'mattermost_test', '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement], {encoding: 'utf8'});
    if (!/UPDATE 1/.test(out)) {
        throw new Error(`"${statement}" answered ${out.trim()}`);
    }
}
async function backdate(state, list, deadline, setAt) {
    if (!/^[a-z0-9]{26}$/.test(list.id) || !/^[a-z0-9]{26}$/.test(list.post_id)) {
        throw new Error('not a list with a message');
    }
    sql(state, `UPDATE todolists SET deadline = ${deadline}, deadlinesetat = ${setAt} WHERE id = '${list.id}';`);
    sql(state, `UPDATE posts SET props = jsonb_set(jsonb_set(props, '{todo_list,deadline}', '${deadline}'), '{todo_list,deadline_set_at}', '${setAt}') WHERE id = '${list.post_id}' AND type = 'custom_todo_list' AND props->'todo_list'->>'id' = '${list.id}';`);
    list.deadline = deadline;
    list.deadline_set_at = setAt;
}
// what the page will be given, checked against what was written
async function verifyBackdate(who, list) {
    const mine = await api(who, 'GET', `/todolists/${list.id}`);
    for (const perPage of [30, 60]) {
        const posts = await api(who, 'GET', `/channels/${await getChannelId()}/posts?page=0&per_page=${perPage}`);
        const post = posts.posts[list.post_id];
        const snapshot = post && post.props && post.props.todo_list;
        if (!snapshot || snapshot.deadline !== list.deadline || snapshot.deadline_set_at !== list.deadline_set_at || mine.deadline !== list.deadline || mine.deadline_set_at !== list.deadline_set_at) {
            throw new Error(`the back-dated deadline is not what the server gives (per_page ${perPage}): ${JSON.stringify(snapshot && {d: snapshot.deadline, s: snapshot.deadline_set_at})} / ${JSON.stringify({d: mine.deadline, s: mine.deadline_set_at})}, wanted ${list.deadline} / ${list.deadline_set_at}`);
        }
    }
}
// "set 2 days ago, for 3 days from now", and the like: set through the API for when it is due, then back-dated
async function listSetAgo(state, items, forFromNow, setAgo, checks, viewer) {
    const list = await makeList(items, Date.now() + forFromNow);
    await backdate(state, list, list.deadline, Date.now() - setAgo);
    for (const [who, text] of checks) {
        await check(who, list, text);
    }
    await verifyBackdate(viewer || 'user-1', list);
    return list;
}

// ---- the page, for `do` and the pictures
let browser;
const pages = {};
async function pageOf(who) {
    if (pages[who]) {
        return pages[who];
    }
    const context = await browser.newContext({viewport: {width: 1920, height: 1080}, deviceScaleFactor: 1});
    const page = await context.newPage();
    await page.goto(`${ADDRESS}/login`);
    // the product's own "desktop app or browser?" page comes first
    const inBrowser = page.getByText('View in Browser', {exact: true});
    await inBrowser.or(page.locator('#input_loginId')).first().waitFor({timeout: 60000});
    if (await inBrowser.count()) {
        await inBrowser.click();
    }
    await page.locator('#input_loginId').fill(who);
    await page.locator('#input_password-input').fill(PEOPLE[who]);
    await page.locator('#saveSetting').click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), {timeout: 60000});
    pages[who] = page;
    return page;
}
async function settle(page) {
    await page.mouse.move(1000, 1076); // under the message box: off the card, off every message
    await page.waitForLoadState('networkidle', {timeout: 15000}).catch(() => {});
    await sleep(1500);
}
async function openChannel(page) {
    await page.goto(CHANNEL_URL);
    await page.locator('#post_textbox').waitFor({timeout: 60000});
    await page.waitForLoadState('networkidle', {timeout: 15000}).catch(() => {});
    await dismissOnboarding(page);
}
// the product's own panels: its dialogs, the "Welcome to Mattermost" list, and the bar that asks for
// permission to show notifications
async function dismissOnboarding(page) {
    await sleep(2500);
    for (let i = 0; i < 6; i++) {
        const dialog = page.locator('.modal.in');
        const noThanks = page.getByText(/^No thanks/);
        const bar = page.locator('.announcement-bar');
        if (await dialog.count()) {
            console.log(`  dismissing the product's dialog: ${(await dialog.first().innerText()).slice(0, 80).replace(/\n/g, ' / ')}`);
            await dialog.first().locator('button.close, button[aria-label="Close"]').first().click();
        } else if (await noThanks.count()) {
            await noThanks.first().click();
        } else if (await bar.count()) {
            console.log(`  dismissing the product's bar: ${(await bar.first().innerText()).slice(0, 80).replace(/\n/g, ' / ')}`);
            await bar.first().locator('.announcement-bar__close, a.close, button').last().click();
        } else {
            return;
        }
        await sleep(1200);
    }
}
function postOf(page, list) {
    return page.locator(`#post_${list.post_id || list.id}`);
}
// the card's drawn frame: its border, its coloured edge and everything in them
function cardOf(page, list) {
    return postOf(page, list).locator('.attachment__content--todo-list');
}
// the channel, with the list's message in view
async function openList(page, list) {
    await openChannel(page);
    const post = postOf(page, list);
    await post.waitFor({timeout: 30000});
    await post.scrollIntoViewIfNeeded();
    await cardOf(page, list).waitFor({timeout: 30000});
    await settle(page);
    await post.scrollIntoViewIfNeeded();
}
async function shoot(page, id, locator) {
    await page.screenshot({path: path.join(OUT, 'built-window', `${id}.png`)});
    if (locator === 'window') {
        fs.copyFileSync(path.join(OUT, 'built-window', `${id}.png`), path.join(OUT, 'built', `${id}.png`));
    } else {
        await locator.screenshot({path: path.join(OUT, 'built', `${id}.png`)});
    }
}
async function openMenu(page, list) {
    await postOf(page, list).hover({position: {x: 700, y: 12}});
    await page.locator(`#CENTER_button_${list.post_id}`).click();
    const menu = page.locator(`#CENTER_dropdown_${list.post_id}`);
    await menu.waitFor({timeout: 10000});
    return menu;
}

// ---- the states. Each returns a note ('' when the state is as described).
const shared = {};
const KEITH_FIRST = [['keith.ryan', 'Write release notes']];
const takers = {
    async 'list-draft__empty'(id) {
        return draft(id, false);
    },
    async 'list-draft__filled'(id) {
        return draft(id, true);
    },
    async 'list-owner__card'(id) {
        const list = await listSetAgo(id, THREE, 3 * DAY, 2 * DAY, KEITH_FIRST);
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'list-owner__nothing-done'(id) {
        const list = await listSetAgo(id, THREE, 3 * DAY, 2 * DAY, []);
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'list-menu__owner'(id) {
        const list = await listSetAgo(id, THREE, 3 * DAY, 2 * DAY, KEITH_FIRST);
        const page = await pageOf('user-1');
        await openList(page, list);
        const menu = await openMenu(page, list);
        await settle(page);
        await shoot(page, id, menu);
        return 'In the whole window the message stays highlighted while its menu is open.';
    },
    async 'items-member__card'(id) {
        const list = await listSetAgo(id, THREE, 3 * DAY, 2 * DAY, [...KEITH_FIRST, ['user-1', 'Update the changelog']], 'keith.ryan');
        const page = await pageOf('keith.ryan');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'deadline-add__none-owner'(id) {
        const list = await makeList(THREE);
        await check('keith.ryan', list, 'Write release notes');
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'deadline-add__none-member'(id) {
        const list = await makeList(THREE);
        await check('keith.ryan', list, 'Write release notes');
        const page = await pageOf('keith.ryan');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'deadline-add__editing'(id) {
        const list = await listSetAgo(id, THREE, 3 * DAY, 2 * DAY, KEITH_FIRST);
        const page = await pageOf('user-1');
        await openList(page, list);
        await cardOf(page, list).getByRole('button', {name: 'Change the deadline'}).click();
        const dialog = page.locator('.modal.in .modal-content, .modal .modal-content').last();
        await dialog.waitFor({timeout: 10000});
        await settle(page);
        await shoot(page, id, dialog);
        return '';
    },
    async 'items-edit__editor'(id) {
        const list = await makeList(THREE);
        await check('keith.ryan', list, 'Write release notes');
        const page = await pageOf('user-1');
        await openList(page, list);
        const card = cardOf(page, list);
        await card.getByRole('button', {name: 'Edit items'}).click();
        await card.locator('.TodoListSide--editing').waitFor({timeout: 10000});
        await postOf(page, list).scrollIntoViewIfNeeded();
        await settle(page);
        await shoot(page, id, card);
        return 'The field that adds an item has the focus when the edit opens; focused, it shows no placeholder.';
    },
    async 'items-long__collapsed'(id) {
        const list = await listSetAgo(id, NINE, 3 * DAY, 2 * DAY, [
            ['keith.ryan', 'Write release notes'], ['user-1', 'Freeze the release branch'], ['keith.ryan', 'Run the smoke tests'], ['user-1', 'Draft the announcement'],
        ]);
        shared.long = list;
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'items-long__expanded'(id) {
        const list = shared.long;
        if (!list) {
            throw new Error('the list of items-long__collapsed was not made');
        }
        const page = await pageOf('user-1');
        await openList(page, list);
        const card = cardOf(page, list);
        await card.locator('.TodoListSide--todo .TodoListShowMore').click();
        await card.locator('.TodoListSide--done .TodoListShowMore').click();
        await sleep(500);
        await postOf(page, list).scrollIntoViewIfNeeded();
        await card.scrollIntoViewIfNeeded();
        await settle(page);
        await shoot(page, id, card);
        return '';
    },
    async 'deadline-progress__full'(id) {
        const list = await makeList(THREE, Date.now() + (3 * DAY));
        await check('keith.ryan', list, 'Write release notes');
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'deadline-progress__half'(id) {
        const list = await listSetAgo(id, THREE, 3 * DAY, 3 * DAY, KEITH_FIRST);
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'deadline-progress__close'(id) {
        const list = await makeList(THREE, Date.now() + HOUR);
        await check('keith.ryan', list, 'Write release notes');
        // the build keeps a deadline to the minute: early in a minute, the whole minute 5 ahead is 4.5 to 5 minutes away
        if (Date.now() % MIN > 30000) {
            await sleep(MIN - (Date.now() % MIN) + 300);
        }
        const now = Date.now();
        const deadline = now - (now % MIN) + (5 * MIN);
        await backdate(id, list, deadline, now - (80 * MIN));
        await verifyBackdate('user-1', list);
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return `The deadline is kept to the minute, so it was written as the whole minute ${((deadline - now) / MIN).toFixed(1)} minutes ahead; photographed ${((deadline - Date.now()) / MIN).toFixed(1)} minutes before it.`;
    },
    async 'deadline-progress__overdue'(id) {
        const list = await makeList(THREE, Date.now() + DAY);
        const now = Date.now();
        const deadline = now - (2 * HOUR) - (now % MIN);
        await backdate(id, list, deadline, now - (3 * DAY));
        await check('keith.ryan', list, 'Write release notes');
        await check('user-1', list, 'Update the changelog');
        await verifyBackdate('user-1', list);
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, cardOf(page, list));
        return '';
    },
    async 'confirm__complete'(id) {
        const list = await makeList(SEVEN, Date.now() + (2 * DAY));
        for (let i = 0; i < 6; i++) {
            await check(i % 2 === 0 ? 'keith.ryan' : 'user-1', list, SEVEN[i]);
        }
        shared.completed = list;
        const page = await pageOf('keith.ryan');
        await openList(page, list);
        await cardOf(page, list).getByRole('checkbox', {name: 'Announce in Town Square'}).click({force: true});
        const dialog = page.locator('#todoListCompleteModal .modal-content');
        await dialog.waitFor({timeout: 10000});
        await settle(page);
        await shoot(page, id, dialog);
        return '';
    },
    async 'items-completed__card'(id) {
        const list = shared.completed;
        if (!list) {
            throw new Error('the list of confirm__complete was not made');
        }
        const page = await pageOf('keith.ryan');
        const dialog = page.locator('#todoListCompleteModal');
        shared.completedFrom = Date.now() - 2000;
        await dialog.getByRole('button', {name: 'Complete list'}).click();
        await dialog.waitFor({state: 'detached', timeout: 10000});
        await sleep(1500);
        await postOf(page, list).scrollIntoViewIfNeeded();
        await settle(page);
        await shoot(page, id, cardOf(page, list));
        return 'The card says "Completed 1 day early" for a deadline set 2 days ahead: the build rounds the time down.';
    },
    async 'items-completed__message'(id) {
        const list = shared.completed;
        if (!list) {
            throw new Error('the list of confirm__complete was not made');
        }
        const posts = await api('keith.ryan', 'GET', `/channels/${await getChannelId()}/posts?page=0&per_page=30`);
        const told = Object.values(posts.posts).filter((p) => p.type === 'system_todo_list_completed' && !p.root_id && JSON.stringify(p.props || {}).includes(list.id));
        if (told.length !== 1) {
            throw new Error(`${told.length} messages in the channel say that this list was completed`);
        }
        console.log(`  completed message ${told[0].id}: ${told[0].message}`);
        const page = await pageOf('keith.ryan');
        const message = page.locator(`#post_${told[0].id}`);
        await message.waitFor({timeout: 10000});
        await message.scrollIntoViewIfNeeded();
        await settle(page);
        await shoot(page, id, message);
        return 'The message says "1 day early" for a deadline set 2 days ahead: the build rounds the time down.';
    },
    async 'list-thread__channel'(id) {
        const list = await listSetAgo(id, THREE, 3 * DAY, 2 * DAY, KEITH_FIRST);
        await reply('keith.ryan', list, 'highlights only, or the long changelog?');
        await reply('user-1', list, 'highlights, link the PRs');
        shared.thread = list;
        const page = await pageOf('user-1');
        await openList(page, list);
        await shoot(page, id, postOf(page, list));
        return 'The message shows 3 replies, not 2: the build itself posts a line in the thread when a deadline is set.';
    },
    async 'list-thread__panel'(id) {
        const list = shared.thread;
        if (!list) {
            throw new Error('the list of list-thread__channel was not made');
        }
        const page = await pageOf('user-1');
        await openList(page, list);
        await postOf(page, list).locator('.ThreadFooter .ReplyButton').click();
        await page.locator(`#rhsPost_${list.post_id}`).waitFor({timeout: 10000});
        await settle(page);
        await shoot(page, id, 'window');
        return 'The thread holds 3 replies, not 2: the build itself posts a line in the thread when a deadline is set (it gives the time the deadline is for).';
    },
    async 'confirm__delete'(id) {
        const list = await makeList(THREE);
        await check('keith.ryan', list, 'Write release notes');
        await reply('keith.ryan', list, 'highlights only?');
        await reply('user-1', list, 'yes');
        shared.deleted = list;
        const page = await pageOf('user-1');
        await openList(page, list);
        const menu = await openMenu(page, list);
        await menu.getByRole('menuitem', {name: /Delete/}).click();
        const dialog = page.locator('#todoListDeleteModal .modal-content');
        await dialog.waitFor({timeout: 10000});
        await settle(page);
        await shoot(page, id, dialog);
        return '';
    },
    async 'list-delete__line'(id) {
        const list = shared.deleted;
        if (!list) {
            throw new Error('the list of confirm__delete was not made');
        }
        const page = await pageOf('user-1');
        const dialog = page.locator('#todoListDeleteModal');
        await dialog.getByRole('button', {name: 'Delete list'}).click();
        await dialog.waitFor({state: 'detached', timeout: 10000});
        await sleep(1500);
        const post = postOf(page, list);
        await post.waitFor({timeout: 10000});
        await post.scrollIntoViewIfNeeded();
        // the line keeps the highlight and the "more" button of the menu it was deleted from until the pointer
        // has been over it: pass over it and leave, as a person's pointer does
        await settle(page);
        const stuck = await post.evaluate((el) => getComputedStyle(el).backgroundColor);
        await post.hover({position: {x: 700, y: 12}});
        await sleep(300);
        await settle(page);
        const after = await post.evaluate((el) => getComputedStyle(el).backgroundColor);
        console.log(`  background before the pointer passed over the line: ${stuck}; after: ${after}`);
        await shoot(page, id, post);
        return 'Straight after the deletion the line stayed highlighted, with the "more" button of the menu it was deleted from, until the pointer passed over it; photographed after the pointer had passed over it and left.';
    },
};

async function draft(id, filled) {
    const page = await pageOf('user-1');
    await openChannel(page);
    const before = (await drafts()).map((l) => l.id);
    await page.locator('#post_textbox').click();
    await page.keyboard.type('/todo Release 2.0', {delay: 20});
    await sleep(800);
    await page.keyboard.press('Enter');
    let list;
    for (let i = 0; i < 40 && !list; i++) {
        await sleep(250);
        list = (await drafts()).find((l) => !before.includes(l.id));
    }
    if (!list) {
        throw new Error('sending "/todo Release 2.0" made no draft');
    }
    console.log(`  draft ${list.id}`);
    const card = cardOf(page, list);
    await card.waitFor({timeout: 15000});
    if (filled) {
        if (!await card.locator('.TodoListSide--editing').count()) {
            await card.getByRole('button', {name: 'Edit items'}).click();
        }
        const add = card.locator('.TodoListEditor__add input');
        for (const text of THREE) {
            await add.click();
            await page.keyboard.type(text, {delay: 10});
            await page.keyboard.press('Enter');
            await sleep(200);
        }
        await card.locator('.TodoListEditor__actions').getByRole('button', {name: 'Save'}).click();
        await card.locator('.TodoListSide--editing').waitFor({state: 'detached', timeout: 10000});
    }
    await postOf(page, list).scrollIntoViewIfNeeded();
    await settle(page);
    await shoot(page, id, card);
    return '';
}

// a state that carries on from another is taken straight after it
const ORDER = [
    'list-draft__empty', 'list-draft__filled', 'list-owner__card', 'list-owner__nothing-done', 'list-menu__owner', 'items-member__card',
    'deadline-add__none-owner', 'deadline-add__none-member', 'deadline-add__editing', 'items-edit__editor', 'items-long__collapsed', 'items-long__expanded',
    'deadline-progress__full', 'deadline-progress__half', 'deadline-progress__close', 'deadline-progress__overdue',
    'confirm__complete', 'items-completed__card', 'items-completed__message', 'list-thread__channel', 'list-thread__panel', 'confirm__delete', 'list-delete__line',
];

(async () => {
    const wanted = process.argv.slice(2);
    const ids = ORDER.filter((id) => !wanted.length || wanted.includes(id));
    const file = path.join(OUT, 'capture.json');
    const known = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {states: []};
    const results = Object.fromEntries(known.states.map((s) => [s.id, s]));

    browser = await chromium.launch({headless: true});
    for (const id of ids) {
        const state = STATES.find((s) => s.id === id);
        console.log(`${id} …`);
        fs.rmSync(path.join(OUT, 'built', `${id}.png`), {force: true});
        try {
            const note = await takers[id](id);
            results[id] = {id, captured: true, note};
            console.log('  captured');
        } catch (error) {
            const page = await pageOf(state.as);
            await page.screenshot({path: path.join(OUT, 'built-window', `${id}.png`)});
            fs.rmSync(path.join(OUT, 'built', `${id}.png`), {force: true});
            results[id] = {id, captured: false, note: String(error.message).split('\n')[0]};
            console.log(`  NOT captured: ${error.message}`);
        }
    }
    await browser.close();

    fs.writeFileSync(file, JSON.stringify({
        run: path.basename(path.dirname(OUT)),
        address: ADDRESS,
        taken: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
        states: STATES.map((s) => results[s.id]).filter(Boolean),
    }, null, 2) + '\n');
})();
