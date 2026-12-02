import assert from "node:assert/strict";
import test from "node:test";
import { prepareDraftChanges, rememberDraftIds } from "../components/bio/draft-changes.ts";
import { articleImageIds, articleImageSource } from "../lib/blog-media.ts";

test("an edit sends only the changed sections and keeps existing IDs", () => {
  const state = {displayName:"Studio",gallery:[{clientKey:"old",id:"work",title:"Landscape"}]};
  const initial = JSON.stringify(state);
  assert.deepEqual(prepareDraftChanges(initial, JSON.stringify({...state,displayName:"Atelier"}), new Map()).changed, {displayName:"Atelier"});
  const removed = prepareDraftChanges(initial, JSON.stringify({...state,gallery:[]}), new Map());
  assert.deepEqual(removed.changed, {gallery:[]});
  const updated = prepareDraftChanges(initial, JSON.stringify({...state,gallery:[{...state.gallery[0],title:"Coast"}]}), new Map());
  assert.deepEqual(updated.changed.gallery, [{id:"work",title:"Coast"}]);
});

test("a queued edit keeps new project IDs after reordering and journal IDs after editing a slug", () => {
  const initial = '{"gallery":[],"blogPosts":[]}';
  const rows = {gallery:[{clientKey:"a"},{clientKey:"b"}], blogPosts:[{clientKey:"article",slug:"-summer-"}]};
  const ids = new Map();
  const sent = prepareDraftChanges(initial, JSON.stringify(rows), ids).sent;
  rememberDraftIds(sent,{gallery:[{id:"project1",position:0},{id:"project2",position:1}],blogPosts:[{id:"article1",slug:"summer"}]},ids);
  const updated = {gallery:rows.gallery.toReversed(),blogPosts:[{clientKey:"article",slug:"fall"}]};
  const {changed} = prepareDraftChanges(JSON.stringify(rows),JSON.stringify(updated),ids);
  assert.deepEqual(changed.gallery.map(row=>row.id),["project2","project1"]);
  assert.deepEqual(changed.blogPosts,[{slug:"fall",id:"article1"}]);
});

test("article body image references count only managed image nodes", () => {
  const id = "30313467-abcd-4abc-8def-0123456789ab";
  const src = "/api/media/assets/" + id;
  const image = {type:"image",attrs:{src}};
  assert.deepEqual(articleImageIds({type:"doc",content:[{type:"paragraph",attrs:{src},content:[image,image]}]}),[id]);
  assert.deepEqual(articleImageIds({type:"paragraph",attrs:{src}}),[]);
  assert.equal(articleImageSource(src),src);
  assert.equal(articleImageSource(src + "?other"),null);
});


test("editing one project or partnership keeps every sibling's visibility in the save payload", () => {
  for (const collection of ["gallery", "collaborations"]) {
    const items = ["draft", "archived", "soft_hidden", "published"].map(status => ({
      clientKey: status, id: status, title: status, status,
    }));
    const before = JSON.stringify({[collection]: items});
    const after = JSON.stringify({[collection]: items.map(item =>
      item.id === "published" ? {...item, title: "Revised"} : item)});
    const {changed} = prepareDraftChanges(before, after, new Map());
    assert.deepEqual(changed[collection].map(({id, status}) => [id, status]), items.map(item => [item.id, item.status]));
  }
});

test("draft preview includes only website-eligible projects, partnerships, and articles", async () => {
  const { previewSnapshot } = await import("../components/bio/studio-preview.ts");
  const rows = ["draft", "archived", "soft_hidden", "published"].map(status => ({status, id:status}));
  const snapshot = previewSnapshot({links:[], gallery:rows, collaborations:rows}, {profile:{}, blogPosts:rows}, () => undefined);
  for (const section of [snapshot.gallery, snapshot.collaborations, snapshot.blog_posts]) {
    assert.deepEqual(section.map(item => item.id), ["published"]);
  }
});
