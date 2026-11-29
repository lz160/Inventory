import React from 'react';
import { FinanceIncomeView } from './FinanceIncomeView';
import { FinanceExpenseView } from './FinanceExpenseView';
import { FinanceSummaryView } from './FinanceSummaryView';

export type FinanceTab = 'income' | 'expense' | 'summary';

interface FinanceModuleProps {
  activeTab: FinanceTab;
  onChangeTab: (tab: FinanceTab) => void;
}

export const FinanceModule: React.FC<FinanceModuleProps> = ({ activeTab, onChangeTab }) => {
  return (
    <div data-testid="finance-module" className="space-y-4">
      {activeTab === 'income' && <FinanceIncomeView />}
      {activeTab === 'expense' && <FinanceExpenseView />}
      {activeTab === 'summary' && <FinanceSummaryView onNavigateTab={onChangeTab} />}
    </div>
  );
};
