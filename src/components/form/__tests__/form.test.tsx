import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import {
  Chips,
  Disclosure,
  Field,
  FormSegmented,
  NumberInput,
  Select,
  SummaryBlock,
  TabPanel,
  Tabs,
  TextInput,
  Textarea,
  panelId,
  tabId,
} from '..';

afterEach(cleanup);

describe('Field', () => {
  it('欄名是 <label for>，說明與錯誤掛在 aria-describedby，錯誤時 aria-invalid', () => {
    render(
      <Field label="股數" hint="填總股數" error="股數要大於 0" aside={<button type="button">修改</button>}>
        <NumberInput value="" onChange={() => undefined} />
      </Field>,
    );
    const input = screen.getByLabelText('股數');
    expect(input.tagName).toBe('INPUT');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const describedBy = input.getAttribute('aria-describedby')!.split(' ');
    expect(describedBy).toHaveLength(2);
    expect(document.getElementById(describedBy[0]!)).toHaveTextContent('填總股數');
    expect(document.getElementById(describedBy[1]!)).toHaveTextContent('股數要大於 0');
    expect(screen.getByRole('alert')).toHaveTextContent('股數要大於 0');
    expect(screen.getByRole('button', { name: '修改' })).toBeInTheDocument();
  });

  it.each([
    ['Select', <Select key="s" value="" onChange={() => undefined}><option value="">a</option></Select>],
    ['Textarea', <Textarea key="t" value="" onChange={() => undefined} />],
  ])('%s 也接得到 Field 補上的 id／aria-*（不是各自手寫 class 的裸元素）', (_name, control) => {
    render(
      <Field label="備註" hint="可留空" error="太長了">
        {control}
      </Field>,
    );
    const el = screen.getByLabelText('備註');
    expect(el).toHaveClass('fm-input');
    expect(el).toHaveAttribute('aria-invalid', 'true');
    const describedBy = el.getAttribute('aria-describedby')!.split(' ');
    expect(document.getElementById(describedBy[0]!)).toHaveTextContent('可留空');
    expect(document.getElementById(describedBy[1]!)).toHaveTextContent('太長了');
  });

  it("kind='group'：欄名不是 <label>，一組按鈕用 aria-labelledby 拿到名稱", () => {
    render(
      <Field label="券商" kind="group">
        <Chips options={[{ value: 'a', label: 'A' }]} value="" onChange={() => undefined} />
      </Field>,
    );
    expect(screen.getByRole('radiogroup', { name: '券商' })).toBeInTheDocument();
    expect(document.querySelector('label')).toBeNull();
  });

  it('沒給 id 時自動產生、兩個 Field 不會撞 id', () => {
    render(
      <>
        <Field label="甲">
          <TextInput />
        </Field>
        <Field label="乙">
          <TextInput />
        </Field>
      </>,
    );
    expect(screen.getByLabelText('甲').id).not.toBe(screen.getByLabelText('乙').id);
  });
});

describe('TextInput / NumberInput', () => {
  it('NumberInput：右對齊等寬（fm-num）、預設 inputMode=decimal；readOnly 換唯讀底', () => {
    render(
      <>
        <NumberInput aria-label="價" value="1,180" onChange={() => undefined} />
        <NumberInput aria-label="費" value="168" readOnly />
        <NumberInput aria-label="股" inputMode="numeric" emphasis value="" onChange={() => undefined} />
      </>,
    );
    expect(screen.getByLabelText('價')).toHaveClass('fm-input', 'fm-num');
    expect(screen.getByLabelText('價')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByLabelText('費')).toHaveClass('is-readonly');
    expect(screen.getByLabelText('費')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('股')).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByLabelText('股')).toHaveClass('is-emphasis');
  });

  it('TextInput mono 加等寬 class、ref 拿得到 <input>', () => {
    let el: HTMLInputElement | null = null;
    render(
      <TextInput
        aria-label="日"
        mono
        type="date"
        ref={(node) => {
          el = node;
        }}
      />,
    );
    expect(screen.getByLabelText('日')).toHaveClass('fm-input', 'fm-mono');
    expect(el).toBe(screen.getByLabelText('日'));
  });
});

function ChipsHarness(props: { deselectable?: boolean; onChange?: (v: string) => void }) {
  const [value, setValue] = useState<string>('b');
  return (
    <Chips
      aria-label="分類"
      options={[
        { value: 'a', label: '餐飲' },
        { value: 'b', label: '交通' },
        { value: 'c', label: '訂閱', disabled: true },
        { value: 'd', label: '其他' },
      ]}
      value={value}
      deselectable={props.deselectable}
      onChange={(v) => {
        setValue(v);
        props.onChange?.(v);
      }}
    >
      <button type="button">＋</button>
    </Chips>
  );
}

describe('Chips', () => {
  it('radiogroup：選中那顆 aria-checked、是唯一的 tab stop；點別顆就換', async () => {
    const user = userEvent.setup();
    render(<ChipsHarness />);
    const group = screen.getByRole('radiogroup', { name: '分類' });
    expect(within(group).getByRole('radio', { name: '交通' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByRole('radio', { name: '交通' })).toHaveAttribute('tabindex', '0');
    expect(within(group).getByRole('radio', { name: '餐飲' })).toHaveAttribute('tabindex', '-1');
    await user.click(within(group).getByRole('radio', { name: '餐飲' }));
    expect(within(group).getByRole('radio', { name: '餐飲' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByRole('radio', { name: '餐飲' })).toHaveClass('is-on');
  });

  it('方向鍵移動並選取、略過停用的、循環', () => {
    render(<ChipsHarness />);
    const group = screen.getByRole('radiogroup', { name: '分類' });
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    // 訂閱 停用 → 跳到 其他
    expect(screen.getByRole('radio', { name: '其他' })).toHaveAttribute('aria-checked', 'true');
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: '其他' }));
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(screen.getByRole('radio', { name: '餐飲' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(group, { key: 'End' });
    expect(screen.getByRole('radio', { name: '其他' })).toHaveAttribute('aria-checked', 'true');
  });

  it('deselectable：再點選中的那顆 = 取消（onChange("")）；預設不會取消', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { unmount } = render(<ChipsHarness onChange={onChange} />);
    await user.click(screen.getByRole('radio', { name: '交通' }));
    expect(onChange).not.toHaveBeenCalled();
    unmount();

    render(<ChipsHarness deselectable onChange={onChange} />);
    await user.click(screen.getByRole('radio', { name: '交通' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.getByRole('radio', { name: '交通' })).toHaveAttribute('aria-checked', 'false');
  });

  it('children 接在同一列、但在 radiogroup 外面；accent2 變體', () => {
    render(
      <Chips variant="accent2" aria-label="對象" options={[{ value: 'x', label: '全聯' }]} value="x" onChange={() => undefined}>
        <input aria-label="其他對象" />
      </Chips>,
    );
    const group = screen.getByRole('radiogroup', { name: '對象' });
    expect(group).toHaveClass('is-accent2');
    expect(within(group).queryByRole('textbox')).toBeNull();
    expect(group.parentElement).toHaveClass('fm-chips-line');
    expect(within(group.parentElement!).getByRole('textbox', { name: '其他對象' })).toBeInTheDocument();
  });
});

describe('FormSegmented', () => {
  it('radiogroup、tone 與第二行小字、方向鍵切換', () => {
    const onChange = vi.fn();
    render(
      <FormSegmented
        aria-label="漲跌色"
        options={[
          { value: 'tw', label: '紅漲綠跌', sub: '台股慣例', tone: 'up' },
          { value: 'intl', label: '綠漲紅跌', sub: '國際慣例' },
        ]}
        value="tw"
        onChange={onChange}
      />,
    );
    const group = screen.getByRole('radiogroup', { name: '漲跌色' });
    expect(group).toHaveClass('fm-seg', 'is-two-line');
    const tw = screen.getByRole('radio', { name: /紅漲綠跌/ });
    expect(tw).toHaveTextContent('台股慣例');
    expect(tw).toHaveAttribute('aria-checked', 'true');
    expect(tw).toHaveClass('is-on', 'tone-up');
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('intl');
  });

  it('disabled：整組不能按', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <FormSegmented
        aria-label="買賣別"
        options={[
          { value: 'buy', label: '買進' },
          { value: 'sell', label: '賣出' },
        ]}
        value="buy"
        disabled
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('radio', { name: '賣出' })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: '賣出' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

function TabsHarness() {
  const [tab, setTab] = useState<'trade' | 'expense'>('trade');
  return (
    <>
      <Tabs
        items={[
          { value: 'trade', label: '交易' },
          { value: 'expense', label: '消費' },
        ]}
        value={tab}
        onChange={setTab}
        label="記一筆類型"
        idBase="t"
      />
      <TabPanel idBase="t" value="trade" active={tab === 'trade'}>
        <input aria-label="股數" />
      </TabPanel>
      <TabPanel idBase="t" value="expense" active={tab === 'expense'}>
        <input aria-label="金額" />
      </TabPanel>
    </>
  );
}

describe('Tabs / TabPanel', () => {
  it('tablist → tab aria-selected／aria-controls；panel 用 hidden 藏起來而不卸載', async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);
    const trade = screen.getByRole('tab', { name: '交易' });
    expect(screen.getByRole('tablist', { name: '記一筆類型' })).toBeInTheDocument();
    expect(trade).toHaveAttribute('aria-selected', 'true');
    expect(trade).toHaveAttribute('aria-controls', panelId('t', 'trade'));
    expect(trade.id).toBe(tabId('t', 'trade'));
    expect(screen.getByRole('tabpanel', { name: '交易' })).toBeInTheDocument();

    await user.type(screen.getByLabelText('股數'), '100');
    await user.click(screen.getByRole('tab', { name: '消費' }));
    expect(screen.getByRole('tab', { name: '消費' })).toHaveAttribute('aria-selected', 'true');
    // 交易那頁只是藏起來：值還在
    expect(screen.getByLabelText('股數', { selector: 'input' })).toHaveValue('100');
    expect(document.getElementById(panelId('t', 'trade'))).toHaveAttribute('hidden');
  });

  it('左右鍵切換並把焦點移到新的 tab', () => {
    render(<TabsHarness />);
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '消費' })).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '消費' }));
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '交易' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('SummaryBlock', () => {
  it('名稱／數字／小字；數字是 aria-live；沒有附加列時不畫分隔', () => {
    const { container } = render(
      <SummaryBlock label="預估總金額" value="−118,168" detail="含費 168">
        {false}
        {null}
        {''}
      </SummaryBlock>,
    );
    expect(screen.getByText('預估總金額')).toHaveClass('fm-summary-label');
    expect(screen.getByText('−118,168')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('含費 168')).toHaveClass('fm-summary-detail');
    expect(container.querySelector('.fm-summary-extra')).toBeNull();
  });

  it('有附加列才畫；tone 給損益色', () => {
    const { container } = render(
      <SummaryBlock label="已實現" value="+1,000" tone="up">
        <div>已實現損益</div>
      </SummaryBlock>,
    );
    expect(container.querySelector('.fm-summary-extra')).toHaveTextContent('已實現損益');
    expect(screen.getByText('+1,000')).toHaveClass('up');
  });
});

describe('Disclosure', () => {
  it('預設收起：aria-expanded=false、內容 hidden、摘要看得到；點了展開', async () => {
    const user = userEvent.setup();
    render(
      <Disclosure summary="現金帳戶 · 備註">
        <input aria-label="備註" />
      </Disclosure>,
    );
    const toggle = screen.getByRole('button', { name: /更多/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('現金帳戶 · 備註');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toHaveAttribute('hidden');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).not.toHaveTextContent('現金帳戶');
    expect(screen.getByLabelText('備註')).toBeVisible();
  });

  it('defaultOpen 與受控', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <Disclosure defaultOpen label="進階">
        <span>內容</span>
      </Disclosure>,
    );
    expect(screen.getByRole('button', { name: /進階/ })).toHaveAttribute('aria-expanded', 'true');
    rerender(
      <Disclosure open={false} onOpenChange={onOpenChange} label="進階">
        <span>內容</span>
      </Disclosure>,
    );
    await user.click(screen.getByRole('button', { name: /進階/ }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    // 受控：父層沒改 open，就還是收著
    expect(screen.getByRole('button', { name: /進階/ })).toHaveAttribute('aria-expanded', 'false');
  });
});
