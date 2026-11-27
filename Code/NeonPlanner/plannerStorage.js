/**
 * plannerStorage.js — Neon & Mega Planner goals on the phone (own MMKV
 * instance 'neon-planner'). Local-first like the old Pet Tracker: no server
 * reads or writes for goals. Screens subscribe for live updates.
 */
import { KIND, buildSlots } from './plannerMath';

let storage = null;
try {
  const { createMMKV } = require('react-native-mmkv');
  storage = createMMKV({ id: 'neon-planner' });
} catch (e) { storage = null; }

const KEY = 'goals_v1';
const MAX_GOALS = 20;
const listeners = new Set();

const read = () => {
  try { return JSON.parse(storage?.getString(KEY) || '[]') || []; } catch (e) { return []; }
};
const write = (goals) => {
  try { storage?.set(KEY, JSON.stringify(goals)); } catch (e) { /* storage full or unavailable */ }
  listeners.forEach((fn) => { try { fn(); } catch (e) { /* listener bug */ } });
};

export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const getGoals = () => read();
export const getGoal = (id) => read().find((g) => g.id === id) || null;

export const createGoal = ({ name, type, imageUrl, kind, isFly, isRide, regularOwned = 0, neonOwned = 0 }) => {
  const goal = {
    id: `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name, type, imageUrl: imageUrl || '',
    kind: kind === KIND.MEGA ? KIND.MEGA : KIND.NEON,
    isFly: !!isFly, isRide: !!isRide,
    slots: buildSlots(kind, { regularOwned, neonOwned }),
    createdAt: Date.now(), updatedAt: Date.now(),
    reminderAt: null, reminderId: null, doneAt: null,
  };
  write([goal, ...read()].slice(0, MAX_GOALS));
  return goal;
};

export const saveGoal = (goal) => write(read().map((g) => (g.id === goal.id ? goal : g)));
export const deleteGoal = (id) => write(read().filter((g) => g.id !== id));
