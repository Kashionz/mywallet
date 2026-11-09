import { render, screen } from '@testing-library/react';
import * as Dialog from 'radix-ui/dialog';
import { afterAll, expect, it } from 'vitest';

// 共用 setup 的 afterEach 必須在環境拆掉前沖掉 Radix FocusScope 卸載時排的
// setTimeout(0)。這裡在 afterAll 模擬 vitest 拆 jsdom：把全域 CustomEvent
// 換成非 jsdom 的版本，再等計時器有機會觸發。若 setup 沒沖掉，Radix 會拿到
// 假的 CustomEvent，jsdom 丟 "parameter 1 is not of type 'Event'"，本檔失敗。
afterAll(async () => {
  const g = globalThis as { CustomEvent: unknown };
  const jsdomCustomEvent = g.CustomEvent;
  g.CustomEvent = class NotJsdomEvent {
    constructor(public type: string) {}
  };
  try {
    await new Promise((resolve) => setTimeout(resolve, 5));
  } finally {
    g.CustomEvent = jsdomCustomEvent;
  }
});

it('測試結束時仍開著的 Radix 對話框，卸載後不留計時器到環境拆掉之後', () => {
  render(
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined}>
          <Dialog.Title>仍開著的對話框</Dialog.Title>
          <button type="button">確定</button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>,
  );
  expect(screen.getByRole('dialog', { name: '仍開著的對話框' })).toBeInTheDocument();
});
