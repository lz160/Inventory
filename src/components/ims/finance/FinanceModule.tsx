import React, { useEffect, useState } from 'react';
import { useIms } from '../../../context/ImsContext';
import { FinanceClosingView } from './FinanceClosingView';
import { FinanceIncomeView } from './FinanceIncomeView';
import { FinanceExpenseView } from './FinanceExpenseView';
import { FinanceSummaryView } from './FinanceSummaryView';

export type FinanceTab = 'income' | 'expense' | 'summary';

interface FinanceModuleProps {
  activeTab: FinanceTab;
  onChangeTab: (tab: FinanceTab) => void;
}

export const FinanceModule: React.FC<FinanceModuleProps> = ({ activeTab, onChangeTab }) => {
  const { lang, currentStore } = useIms();
  const tabClass = 'app-section-tab min-h-10 rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700 aria-pressed:border-indigo-200 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-700';
  const [closing, setClosing] = useState(false);
  const [closingDate, setClosingDate] = useState<string>();
  const [incomeDate, setIncomeDate] = useState<string>();
  useEffect(() => { if (activeTab !== 'income') setIncomeDate(undefined); }, [activeTab]);
  const openIncome = (date: string) => {
    setIncomeDate(date);
    setClosing(false);
    onChangeTab('income');
  };
  return (
    <div data-testid="finance-module" className="space-y-4">
      {activeTab === 'income' && <FinanceIncomeView key={incomeDate ?? 'income'} initialDate={incomeDate} />}
      {activeTab === 'expense' && <FinanceExpenseView />}
      {activeTab === 'summary' && <>
        <nav data-testid="finance-section-tabs" className="flex flex-wrap gap-2" aria-label={lang === 'zh' ? '财务总览' : 'Finančný prehľad'}>
          <button type="button" aria-pressed={!closing} onClick={() => setClosing(false)}
            className={tabClass}>{lang === 'zh' ? '收支总览' : 'Prehľad'}</button>
          <button type="button" aria-pressed={closing} onClick={() => { setClosingDate(undefined); setClosing(true); }}
            className={tabClass}>{lang === 'zh' ? '日结与月结' : 'Denná a mesačná uzávierka'}</button>
        </nav>
        {closing ? <FinanceClosingView key={`${currentStore?.id}:${closingDate ?? ''}`} initialDate={closingDate} onIncome={openIncome} /> :
          <FinanceSummaryView onOpenIncome={openIncome} onOpenClosing={date => { setClosingDate(date); setClosing(true); }} />}
      </>}
    </div>
  );
};
