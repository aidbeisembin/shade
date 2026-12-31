import { expect, it } from 'bun:test';
import { modelSize } from './model-size';

it('размер модели: МБ, от 1000 МБ в гигабайтах', () => {
  expect(modelSize(225)).toBe('225 МБ');
  expect(modelSize(547)).toBe('547 МБ');
  expect(modelSize(1463)).toBe('1,4 ГБ');
  expect(modelSize(2951)).toBe('2,9 ГБ');
});
