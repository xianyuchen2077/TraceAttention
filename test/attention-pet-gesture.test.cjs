'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../frontend/pages/attention-pet/pet.js'), 'utf8');

class Element {
  listeners = new Map();
  dataset = {};
  captured = new Set();
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  dispatch(type, event) {
    event.currentTarget = this;
    for (const listener of this.listeners.get(type) || []) listener(event);
    if (!event.stopped) this.parent?.dispatch(type, event);
  }
  getBoundingClientRect() { return {left:0, top:0, width:100, height:100}; }
  setAttribute(key,value) {this[key]=value;}
  setPointerCapture(id) {this.captured.add(id);}
  hasPointerCapture(id) {return this.captured.has(id);}
  releasePointerCapture(id) {this.captured.delete(id);}
}
class Button extends Element {}

function mount(companion = false) {
  const pet = companion ? new Element() : new Button();
  const portrait = new Element(), badge = new Element();
  const document = new Element(), window = new Element(), calls = [];
  portrait.parent = badge.parent = pet;
  pet.parent = document;
  document.parent = window;
  pet.querySelector = () => portrait;
  document.getElementById = id => id === 'pet' ? pet : companion ? null : badge;
  Object.assign(window, {innerWidth:108, innerHeight:112});
  window.traceattention = Object.fromEntries(['startDrag','moveDrag','endDrag','openPanel'].map(name =>
    [name, () => calls.push(name)]));
  vm.runInNewContext(source,{window, document, HTMLButtonElement: Button});
  function fire(target,type,overrides={}) {
    target.dispatch(type,{type,target,button:0,buttons:type==='pointerup'?0:1,
      pointerId:1,isPrimary:true,pointerType:'mouse',detail:1,screenX:100,screenY:100,
      clientX:50,clientY:50,preventDefault(){},stopPropagation(){this.stopped=true;},
      stopImmediatePropagation(){this.stopped=true;},...overrides});
  }
  return {pet,portrait,badge,window,calls,fire};
}

for (const entry of ['portrait','badge']) {
  test('click on '+entry+' opens the panel once, with pointer capture',()=>{
    const ui=mount(), target=ui[entry];
    ui.fire(target,'pointerdown');
    assert.ok(ui.pet.hasPointerCapture(1));
    ui.fire(target,'pointermove',{screenX:104});
    ui.fire(target,'pointerup',{screenX:104});
    assert.ok(!ui.calls.includes('moveDrag'));
    assert.ok(!ui.calls.includes('openPanel'));
    ui.fire(target,'click');
    assert.equal(ui.calls.filter(name=>name==='openPanel').length,1);
  });
}

test('drag uses screen coordinates, crosses the exact threshold, and remains a drag on return',()=>{
  const {pet,portrait,calls,fire}=mount();
  fire(portrait,'pointerdown');
  fire(pet,'pointermove',{clientX:90,screenX:104});
  assert.ok(!calls.includes('moveDrag'));
  fire(pet,'pointermove',{screenX:105});
  assert.ok(calls.includes('startDrag'));
  assert.ok(calls.indexOf('startDrag')<calls.indexOf('moveDrag'));
  assert.ok(calls.includes('moveDrag'));
  fire(pet,'pointermove');
  fire(pet,'pointerup');
  assert.ok(!calls.includes('openPanel'));
  assert.equal(calls.filter(n=>n==='endDrag').length,1);
  fire(pet,'click',{detail:0});
  assert.equal(calls.filter(n=>n==='openPanel').length,1);
  fire(pet,'click');
  assert.equal(calls.filter(n=>n==='openPanel').length,1);
  fire(pet,'pointerdown');fire(pet,'pointerup');fire(pet,'click');
  assert.equal(calls.filter(n=>n==='openPanel').length,2);
});

for (const interrupt of ['pointercancel','lostpointercapture','blur']) {
  test(interrupt+' ends the gesture exactly once and allows a fresh click',()=>{
    const {pet,window,calls,fire}=mount();
    fire(pet,'pointerdown');fire(pet,'pointermove',{screenY:112});
    fire(interrupt==='blur'?window:pet,interrupt);
    const after=calls.slice();
    assert.equal(after.filter(n=>n==='endDrag').length,1);
    fire(pet,'pointermove',{screenY:124});fire(pet,'pointerup');
    assert.deepEqual(calls,after);
    fire(pet,'pointerdown');fire(pet,'pointerup');fire(pet,'click');
    assert.equal(calls.filter(n=>n==='openPanel').length,1);
  });
}

test('secondary button does not capture or start a drag',()=>{
  const {pet,calls,fire}=mount();
  fire(pet,'pointerdown',{button:2,buttons:2});
  assert.ok(!pet.hasPointerCapture(1));
  fire(pet,'pointermove',{buttons:2,screenX:125});
  fire(pet,'pointerup',{button:2});
  assert.deepEqual(calls,[]);
});

test('pointer companion displays its pose without panel or drag interaction',()=>{
  const {pet,portrait,calls,fire}=mount(true);
  fire(portrait,'pointerdown');fire(pet,'pointermove',{screenX:120});
  fire(pet,'pointerup');fire(pet,'click');
  assert.ok(!pet.hasPointerCapture(1));
  assert.deepEqual(calls,[]);
});
