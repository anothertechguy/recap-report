// The Team page.
//   GET  /api/people                         who is on the team (owners see everyone; a writer sees themselves)
//   POST /api/people { action: "add", name, owner? }   owner only -> the person + a sign-in link token
//   POST /api/people { action: "link", id? }           a fresh sign-in link: owners for anyone, anyone for themselves
//   POST /api/people { action: "remove", id }          owner only, not yourself
import { handler, readBody, HttpError } from "./_lib.js";
import { listPeople, getPerson, addPerson, removePerson, createInvite, INVITE_DAYS } from "./_auth.js";
import { logActivity } from "./_drafts.js";

const ownerOnly = (data) => {
  if (data.role !== "owner") throw new HttpError(403, "Only someone who manages the team can do that.");
};

export const onRequestGet = handler(async ({ env, data }) => {
  const listed = await listPeople(env);
  // Storage can take up to a minute to list a new record; whoever is asking is always on their own list.
  if (!listed.some((p) => p.id === data.userId)) {
    const me = await getPerson(env, data.userId);
    if (me) listed.unshift(me);
  }
  const people = listed.map((p) => ({ id: p.id, name: p.name, role: p.role, createdAt: p.createdAt, you: p.id === data.userId }));
  return { me: data.user, role: data.role, people: data.role === "owner" ? people : people.filter((p) => p.you), linkDays: INVITE_DAYS };
});

export const onRequestPost = handler(async ({ request, env, data }) => {
  const body = await readBody(request);

  if (body.action === "add") {
    ownerOnly(data);
    const person = await addPerson(env, { name: body.name, role: body.owner ? "owner" : "writer" }, data.user);
    await logActivity(env, data.user, "added to the team:", person.name);
    return { person: { id: person.id, name: person.name, role: person.role, createdAt: person.createdAt, you: false }, token: await createInvite(env, person) };
  }

  if (body.action === "link") {
    const id = body.id || data.userId;
    if (id !== data.userId) ownerOnly(data);
    const person = await getPerson(env, id);
    if (!person) throw new HttpError(404, "That person is no longer on the team.");
    return { person: { id: person.id, name: person.name }, token: await createInvite(env, person) };
  }

  if (body.action === "remove") {
    ownerOnly(data);
    if (body.id === data.userId) throw new HttpError(400, "You can't remove yourself. Ask another team manager to do it.");
    const person = await getPerson(env, body.id);
    if (!person) throw new HttpError(404, "That person is no longer on the team.");
    await removePerson(env, person.id);
    await logActivity(env, data.user, "removed from the team:", person.name);
    return { ok: true };
  }

  throw new HttpError(400, "Bad request.");
});
