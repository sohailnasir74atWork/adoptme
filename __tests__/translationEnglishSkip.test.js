import { _looksLikeEnglish as en } from '../Code/ChatScreen/translation/translationStore';
test('english with emoji / curly quotes / slang is english', () => {
  for (const t of ['I’m trading neon dragon 😂', 'lf mega purrowl', 'dont ask lol…', 'trading cute tiny home', '23', '😂😂', 'win or lose?', 'Hey guys, is anyone really good at valuing houses?', 'okayyy tysmm']) expect([t, en(t)]).toEqual([t, true]);
});
test('other languages are not english', () => {
  for (const t of ['hola como estás', 'Привет', 'ありがとう', 'obrigado pela troca', 'você quer trocar?']) expect([t, en(t)]).toEqual([t, false]);
});
