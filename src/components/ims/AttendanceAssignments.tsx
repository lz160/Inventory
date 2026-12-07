import { useEffect, useState } from 'react';
import { useIms, type UserSummary } from '../../context/ImsContext';
import { canAccessStore } from '../../core/auth/permissions';

type Employee = { id: number; name: string; store_id: number; storeName: string };

export function AttendanceAssignments({ account }: { account: UserSummary }) {
  const { apiCall, lang } = useIms();
  const tr = (zh: string, sk: string) => lang === 'zh' ? zh : sk;
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selected, setSelected] = useState<number[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const endpoint = '/api/users/' + account.id + '/attendance-employees';

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void Promise.all([
      apiCall<{ rows: Employee[] }>('/api/employees', options),
      apiCall<{ employeeIds: number[] }>(endpoint, options),
    ]).then(([directory, grants]) => {
      if (controller.signal.aborted) return;
      setEmployees(directory.rows);
      setSelected(grants.employeeIds);
    }).catch(error => {
      if (!controller.signal.aborted) setStatus(error.message);
    });
    return () => controller.abort();
  }, [apiCall, endpoint]);

  const eligible = employees.filter(employee => canAccessStore(account, employee.store_id));
  async function save() {
    setSaving(true);
    setStatus('');
    try {
      const result = await apiCall<{ employeeIds: number[] }>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({ employeeIds: eligible.filter(e => selected?.includes(e.id)).map(e => e.id) }),
      });
      setSelected(result.employeeIds);
      setStatus(tr('签到名单已保存', 'Zoznam oprávnení bol uložený'));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : tr('保存失败', 'Uloženie zlyhalo'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-slate-300 bg-white p-4">
      <h3 className="text-sm font-bold">{tr('可代签到的员工', 'Zamestnanci na zastupovanie pri príchode')} · {account.username}</h3>
      <p className="text-xs text-slate-600">{tr('选择这个账号可以代签的员工，可多选。', 'Môžete vybrať viacerých zamestnancov z pridelených predajní.')}</p>
      {selected && eligible.length === 0 && <p className="text-sm">{tr('已分配门店暂无员工。', 'V pridelených predajniach nie sú zamestnanci.')}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {selected && eligible.map(employee => (
          <label key={employee.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" disabled={saving} checked={selected.includes(employee.id)}
              onChange={event => {
                const checked = event.target.checked;
                setSelected(checked ? [...selected, employee.id] : selected.filter(id => id !== employee.id));
                setStatus('');
              }} />
            {employee.name} · {employee.storeName}
          </label>
        ))}
      </div>
      <button type="button" disabled={!selected || saving} onClick={() => void save()}
        className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
        {tr('保存签到名单', 'Uložiť oprávnenia na príchod')}
      </button>
      {status && <p role="status" className="text-sm">{status}</p>}
    </section>
  );
}
