import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskList } from '../app/public/workspace.js';

test('parallel new purchases stay independent while queries and existing documents reuse their own tabs',()=>{
  const tasks=new TaskList();
  const first=tasks.open('entry:purchase').task;first.dirty=true;
  const second=tasks.open('entry:purchase').task;
  const sale=tasks.open('entry:sale').task;
  assert.notEqual(first.id,second.id);assert.notEqual(second.id,sale.id);
  assert.equal(first.dirty,true);assert.equal(second.dirty,false);
  const stock=tasks.open('stock');assert.equal(stock.created,true);
  assert.equal(tasks.open('stock').created,false);
  assert.equal(tasks.items.filter(x=>x.route==='stock').length,1);
  const edit=tasks.open('entry:purchase','doc-123');
  assert.equal(tasks.open('entry:purchase','doc-123').task.id,edit.task.id);
  assert.notEqual(tasks.open('entry:purchase','doc-456').task.id,edit.task.id);
  assert.throws(()=>tasks.open('https://outside.example/'),/入口不存在/);
});

test('closing an active task picks an adjacent tab without discarding other unsaved work',()=>{
  const tasks=new TaskList();const purchase=tasks.open('entry:purchase').task;purchase.dirty=true;
  const sale=tasks.open('entry:sale').task;
  const stock=tasks.open('stock').task;
  tasks.active=sale.id;assert.equal(tasks.remove(sale.id),true);assert.equal(tasks.active,stock.id);
  assert.equal(tasks.items.find(x=>x.id===purchase.id).dirty,true);
  assert.equal(tasks.remove('home'),false);
  tasks.remove(stock.id);assert.equal(tasks.active,purchase.id);
  tasks.remove(purchase.id);assert.equal(tasks.active,'home');
});

test('transfer drafts can be edited in parallel and an existing draft is reused',()=>{
  const tasks=new TaskList();
  const first=tasks.open('entry:transfer').task,second=tasks.open('entry:transfer').task;
  assert.notEqual(first.id,second.id);first.dirty=true;assert.equal(second.dirty,false);
  const existing=tasks.open('entry:transfer','draft-1');
  assert.equal(tasks.open('entry:transfer','draft-1').task.id,existing.task.id);
  assert.notEqual(tasks.open('entry:transfer','draft-2').task.id,existing.task.id);
});

test('print tabs open independently and closing the active preview returns to its origin',()=>{
  const tasks=new TaskList();
  const query=tasks.open('documents:purchase').task;
  const other=tasks.open('documents:sale').task;
  const first=tasks.open('print','old:1',{historical:true,originId:query.id}).task;
  const original=tasks.open('print','old:1',{historical:true,original:true,originId:query.id}).task;
  assert.notEqual(first.id,original.id);
  assert.equal(tasks.remove(original.id),true);
  assert.equal(tasks.active,query.id);
  assert.ok(tasks.items.includes(other)&&tasks.items.includes(first));
  tasks.remove(query.id);
  tasks.active=first.id;
  assert.equal(tasks.remove(first.id),true);
  assert.equal(tasks.active,other.id);
});
