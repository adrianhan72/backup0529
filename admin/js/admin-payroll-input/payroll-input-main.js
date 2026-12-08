// ============================================================================
// 급여 입력 페이지 — 전직원 임금대장 일괄 업로드 모달
// ============================================================================

// ── 모듈 스코프: calcPI / calcPIManual / calcPIFixed 공유 ──
let _layoffPay = 0;
let _maternityPay = 0;
let _retroOverpaymentTotal = 0;
let _retroHolidayOverpay = 0; // 소급 결근으로 과지급된 주휴수당
let _fullWeekOtP = 0, _fullWeekNightP = 0, _fullWeekHolP = 0; // 전체주 결근 고정OT 차감
let _partialOtP = 0, _partialNightP = 0, _partialHolP = 0;   // 부분주 결근 고정OT 차감
let _piNetNormalDedP = 0; // 평일 기본급 차감 (결근·지각·조퇴 − 토요일 충당) — gross 차감액 (2026-09-15)
let _piSatConvertH = 0, _piAttLossWeekdayH = 0;              // 토요일 일반전환 (주중 40h 미달)
let _piSatConvertPayOffset = 0, _piSatPremiumLoss = 0;        // ×1.0 충당 / 휴일 가산분 제거
let _piLegalHolOtP = 0, _piLegalHolNightP = 0;                // 공휴일 고정 연장·야간 차감 (유급 8h 유지)

function openPIUploadModal(){
  const coId = currentGlobalCompanyId;
  if(!coId){ toast('고객사를 먼저 선택하세요.','warning'); return; }

  const yr = parseInt(document.getElementById('pi-year')?.value);
  const mo = parseInt(document.getElementById('pi-month')?.value);

  const co = allCompanies.find(c => c.id === coId);
  const coName = co ? co.company_name : '';

  // 부제목 업데이트
  const subEl = document.getElementById('pi-upload-modal-sub');
  if(subEl) subEl.textContent = `${coName}${yr && mo ? `ㆍ${yr}년 ${mo}월` : ''}`;

  // 드롭존·라벨 초기화
  const labelEl = document.getElementById('pi-upload-file-label');
  if(labelEl) labelEl.textContent = '';
  const progressEl = document.getElementById('pi-upload-progress');
  if(progressEl) progressEl.style.display = 'none';

  const modal = document.getElementById('pi-upload-modal');
  if(modal){ modal.style.display = 'flex'; }
}

function closePIUploadModal(){
  const modal = document.getElementById('pi-upload-modal');
  if(modal) modal.style.display = 'none';
  // 파일 input 초기화
  const fileInput = document.getElementById('pi-upload-file-input');
  if(fileInput) fileInput.value = '';
}

/**
 * 전직원 임금대장 일괄 업로드 핸들러
 * - 기존 handleExcelUpload() + validateAndParseExcel() 로직을 그대로 재사용
 */
function handlePIBulkUpload(event){
  const file = event.target.files && event.target.files[0];
  if(!file) return;

  // 파일명 표시
  const labelEl = document.getElementById('pi-upload-file-label');
  if(labelEl) labelEl.textContent = '📎 ' + file.name;

  // 진행 표시
  const progressEl = document.getElementById('pi-upload-progress');
  if(progressEl) progressEl.style.display = 'block';

  // 파일 input 초기화 (같은 파일 재업로드 허용)
  if(event.target && event.target.value !== undefined) event.target.value = '';

  const reader = new FileReader();
  reader.onload = e => {
    if(progressEl) progressEl.style.display = 'none';
    try{
      const wb = XLSX.read(e.target.result, { type:'array', cellStyles:true });
      closePIUploadModal();
      validateAndParseExcel(wb, file.name);
    } catch(err){
      if(progressEl) progressEl.style.display = 'none';
      showUploadReport(false, [`파일을 읽는 중 오류가 발생했습니다: ${err.message}`], [], [], [], []);
    }
  };
  reader.readAsArrayBuffer(file);
}

// ────────────────────────────────────────────────────────────────────────────
// 지급대상자 목록 관련 함수
// ────────────────────────────────────────────────────────────────────────────

/**
 * 급여지급 년월 선택 카드(pi-period-section)의 가시성 동기화
 * - formVisible=true  : 폼(급여 입력/수정 중) → 년월 카드 숨김
 * - formVisible=false : 목록/초기 상태  → 년월 카드 표시
 */
function _syncPIPeriodSectionVisibility(formVisible){
  const sec = document.getElementById('pi-period-section');
  if(!sec) return;
  sec.style.display = formVisible ? 'none' : '';
}

/**
 * 지급대상자 목록 계산에 필요한 데이터를 서버에서 최신 상태로 가져와 캐시에 병합한다.
 * - 같은 세션에서 새로 등록한 대표자·등기임원·특수관계인·근로계약이 즉시 반영되도록 함
 * - 캐시 로드 시의 limit(200/100) 절단과 무관하게 해당 고객사 데이터를 페이지 단위로 모두 가져옴
 */
async function _refreshPITargetSources(coId, yr, mo){
  async function _fetchAll(path){
    let page = 1, rows = [];
    for(;;){
      const sep = path.includes('?') ? '&' : '?';
      const res = await api(`${path}${sep}limit=1000&page=${page}`);
      const part = res?.data || [];
      rows = rows.concat(part);
      if(part.length < 1000 || rows.length >= (res?.total ?? rows.length)) break;
      page++;
    }
    return rows;
  }
  const [companies, employees, contracts, executives, related, payrolls] = await Promise.all([
    _fetchAll('../tables/companies'),
    _fetchAll(`../tables/employees?company_id=${encodeURIComponent(coId)}`),
    _fetchAll(`../tables/contracts?company_id=${encodeURIComponent(coId)}`),
    _fetchAll(`../tables/registered_executives?company_id=${encodeURIComponent(coId)}`),
    _fetchAll(`../tables/related_party_workers?company_id=${encodeURIComponent(coId)}`),
    _fetchAll(`../tables/payrolls?company_id=${encodeURIComponent(coId)}&pay_year=${yr}&pay_month=${mo}`),
  ]);
  // 배열 객체 정체성은 유지한 채 병합 (다른 화면이 들고 있는 참조 보존)
  const _merge = (target, rows) => {
    const idx = new Map(target.map((r, i) => [r.id, i]));
    rows.forEach(r => {
      const i = idx.get(r.id);
      if(i === undefined){ idx.set(r.id, target.length); target.push(r); }
      else target[i] = r;
    });
  };
  _merge(allCompanies, companies);
  _merge(allEmployees, employees);
  _merge(allContracts, contracts);
  _merge(allExecutives, executives);
  _merge(allRelatedParties, related);
  _merge(allPayrolls, payrolls);
  if(typeof _normalizeLoadedData === 'function') _normalizeLoadedData();
}

/**
 * '지급대상자 목록보기' 버튼 클릭 핸들러
 * - 선택된 년/월에 유효한 근로계약이 있는 해당 고객사 근로자 목록을 테이블로 표시
 */
async function loadPITargetList(){
  const coId = currentGlobalCompanyId;
  if(!coId){ toast('고객사를 먼저 선택하세요.', 'warning'); return; }

  const yr = parseInt(document.getElementById('pi-year')?.value);
  const mo = parseInt(document.getElementById('pi-month')?.value);
  if(!yr || !mo){ toast('년도와 월을 선택하세요.', 'warning'); return; }

  // 목록 계산 전 서버 최신 데이터로 캐시 갱신
  // 등기임원·특수관계인 캐시는 로그인 후 갱신되지 않아, 같은 세션에서 등록한 인원이
  // 지급대상자 목록에서 누락되던 문제 방지. (기존에는 캐시가 비어 있을 때만 재조회해서 누락됨)
  try { await _refreshPITargetSources(coId, yr, mo); }
  catch(e){ console.warn('[PI] 지급대상자 데이터 갱신 실패', e); }

  // 산정기준 등록 여부 확인
  const stdCheck = _checkPIStandardsReady(yr, mo, coId);
  if(!stdCheck.ok){
    _showPIStandardsWarn(yr, mo, stdCheck.missing);
    return;
  }

  // ── 근태 데이터 사전 로드 (법정보호휴직자 판별용) ──
  if (typeof window._atlLedgerCache === 'undefined' || window._atlLedgerCache.length === 0) {
    try {
      const res = await fetch(`../tables/attendance_ledger?company_id=${coId}&limit=1000`);
      if (res.ok) {
        const json = await res.json();
        window._atlLedgerCache = json.data || json || [];
      }
    } catch(e) { window._atlLedgerCache = []; }
  }

  // ── 급여 산정기간 계산 (고객사 pay_period_month/day 기준) ──
  const _coPI = (allCompanies||[]).find(c => c.id === coId);
  const _ppMo  = _coPI?.pay_period_month || 'current_month';
  const _ppDay = parseInt(_coPI?.pay_period_day) || 1;
  const _isJeonwol = _ppMo === 'prev_month';
  const _salStartMo = _isJeonwol ? (mo === 1 ? 12 : mo - 1) : mo;
  const _salStartYr = (_isJeonwol && mo === 1) ? yr - 1 : yr;
  const _salStart   = `${_salStartYr}-${String(_salStartMo).padStart(2,'0')}-${String(_ppDay).padStart(2,'0')}`;
  // 급여 산정 종료일 = 시작일 + 1개월 - 1일
  const _salEndDate = new Date(_salStartYr, _salStartMo - 1, _ppDay);
  _salEndDate.setMonth(_salEndDate.getMonth() + 1);
  _salEndDate.setDate(_salEndDate.getDate() - 1);
  const _salEnd = fmtLocalDate(_salEndDate);

  // 해당 고객사 + 해당 년월에 유효 계약이 있는 근로자 필터링
  // 유효 조건: is_draft=false, 파기되지 않음, 계약 기간이 해당 월과 겹침
  // terminate_pending·terminated 포함: 해지일 전까지는 급여 지급 대상
  const VALID_STATUSES = new Set([CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.PENDING, CONTRACT_STATUS.DOCS_INCOMPLETE, CONTRACT_STATUS.TERMINATE_PENDING, CONTRACT_STATUS.RENEWAL_PENDING, CONTRACT_STATUS.TERMINATED]);
  const targetContracts = allContracts.filter(c => {
    if(c.company_id !== coId) return false;
    if(c.is_draft) return false;
    if(c.is_voided_by_amend) return false;
    if(!VALID_STATUSES.has(c.status)) return false;
    // 수습 기능 OFF → 수습 계약 제외
    if (!window._probationFeatureEnabled && typeof isProbationType === 'function' && isProbationType(c.contract_type)) return false;
    // 계약 기간이 급여 산정기간과 겹치는지 확인
    const cStart = c.contract_start || '';
    // 종료일: TERMINATED/TERMINATE_PENDING은 terminate_date, 그 외는 contract_end
    const cEnd   = (c.status === CONTRACT_STATUS.TERMINATED || c.status === CONTRACT_STATUS.TERMINATE_PENDING)
      ? (c.terminate_date || c.contract_end || '')
      : (c.contract_end || '');
    if(cStart && cStart > _salEnd)   return false; // 계약 시작 전
    if(cEnd   && cEnd   < _salStart) return false; // 계약 종료 후
    // 갱신예정 잔재 방어: 갱신 시작일이 이미 지난 renewal_pending 계약 제외 (2026-09-06)
    if(c.status === CONTRACT_STATUS.RENEWAL_PENDING && cStart && cStart <= fmtLocalDate(new Date())) return false;
    return true;
  });

  // 동일 직원의 해지예정+갱신예정 계약이 월 중 공존할 수 있으므로 중복 제거하지 않음
  // (계약상태 배지로 구분: 해지예정/갱신예정)
  const targets = targetContracts.map(c => {
    const emp = allEmployees.find(e => e.id === c.employee_id);
    return { emp, contract: c, _type: 'employee' };
  }).filter(t => t.emp)
    .sort((a,b) => {
      // 같은 직원이면 계약시작일 역순 (최신 계약 먼저)
      if (a.emp.name === b.emp.name) return (b.contract.contract_start||'').localeCompare(a.contract.contract_start||'');
      return (a.emp.name||'').localeCompare(b.emp.name||'','ko');
    });

  // ── 대표자, 등기임원, 특수관계인 추가 (별도 근로계약 없음) ──
  const coData = (allCompanies||[]).find(c => c.id === coId);
  
  // 대표자
  if(coData){
    let reps = [];
    try { reps = typeof coData.representatives === 'string' ? JSON.parse(coData.representatives) : (coData.representatives || []); } catch(e){ reps = []; }
    if(!Array.isArray(reps)) reps = [];
    reps.forEach((r, i) => {
      if(r.name){
        // 유효 근로계약 보유 직원과 동일인일 경우 중복 등록 방지 (계약 정보 우선)
        if(targets.some(t => t._type === 'employee' && t.emp.name === r.name)) return;
        // 퇴사일자 설정 인원 제외
        const _repEmp = (allEmployees||[]).find(x => x.company_id === coId && x.name === r.name);
        if(_repEmp && _repEmp.resign_date) return;
        targets.push({
          emp: { id: `rep_${coId}_${i}`, name: r.name, company_id: coId, employment_category: CONTRACT_TYPE.REPRESENTATIVE },
          contract: null, _type: 'representative'
        });
      }
    });
  }

  // 등기임원
  (allExecutives||[]).filter(e => e.company_id === coId).forEach(e => {
    // 유효 근로계약 보유 직원과 동일인일 경우 중복 등록 방지 (계약 정보 우선)
    if(targets.some(t => t._type === 'employee' && t.emp.name === e.name)) return;
    // 퇴사일자 설정 인원 제외
    const _exEmp = (allEmployees||[]).find(x => x.company_id === coId && (x.name === e.name || (e.employee_number && x.employee_number === e.employee_number)));
    if(_exEmp && _exEmp.resign_date) return;
    targets.push({
      emp: { id: e.id, name: e.name, company_id: coId, employment_category: CONTRACT_TYPE.EXECUTIVE, position: e.position, created_at: e.created_at },
      contract: null, _type: 'executive'
    });
  });

  // 특수관계인
  (allRelatedParties||[]).filter(r => r.company_id === coId).forEach(r => {
    // 유효 근로계약 보유 직원과 동일인일 경우 중복 등록 방지 (계약 정보 우선)
    if(targets.some(t => t._type === 'employee' && t.emp.name === r.name)) return;
    // 퇴사일자 설정 인원 제외
    const _relEmp = (allEmployees||[]).find(x => x.company_id === coId && (x.name === r.name || (r.employee_number && x.employee_number === r.employee_number)));
    if(_relEmp && _relEmp.resign_date) return;
    targets.push({
      emp: { id: r.id, name: r.name, company_id: coId, employment_category: CONTRACT_TYPE.RELATED_PARTY, position: r.relationship, created_at: r.created_at },
      contract: null, _type: 'related_party'
    });
  });

  // ③ 확정 저장 직원 Set (is_draft=false 만) + payrollId 매핑
  const paidPayrollMap = new Map(); // employee_id → payroll_id
  (allPayrolls||[])
    .filter(p => p.company_id===coId && p.pay_year===yr && p.pay_month===mo && !p.is_draft)
    .forEach(p => paidPayrollMap.set(p.employee_id, p.id));
  const paidEmpIds = new Set(paidPayrollMap.keys());

  // 제목·배지 업데이트
  const moLabel = `${yr}년 ${mo}월`;
  const titleEl = document.getElementById('pi-target-list-title');
  const badgeEl = document.getElementById('pi-target-list-badge');
  if(titleEl) titleEl.textContent = `${moLabel} 지급대상자 목록`;
  if(badgeEl) badgeEl.textContent = `${targets.length}명`;

  // 테이블 바디 렌더링
  const tbody = document.getElementById('pi-target-list-body');
  if(!tbody) return;

  if(!targets.length){
    tbody.innerHTML = `<tr><td colspan="7" class="cen-empty"><i class="fas fa-inbox"></i> ${moLabel}에 급여 입력 대상(유효 근로계약 직원 또는 대표자·등기임원·특수관계인)이 없습니다.</td></tr>`;
  } else {
    tbody.innerHTML = targets.map(({emp, contract, _type}) => {
      // 대표자·등기임원·특수관계인: 가상 계약 데이터
      const isVirtual = !contract;
      
      // 실제 근로계약이 존재하는지 확인 (이름 + 회사로 매칭)
      let actualContract = contract;
      if(isVirtual && emp.name){
        const matchedEmp = allEmployees.find(e => e.company_id === coId && e.name === emp.name);
        if(matchedEmp){
          const matchedContract = allContracts.find(c => 
            c.employee_id === matchedEmp.id && !c.is_draft && !c.is_voided_by_amend &&
            [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.PENDING].includes(c.status)
          );
          if(matchedContract) actualContract = matchedContract;
        }
      }
      
      const catRaw  = emp.employment_category || '';
      const cat     = CONTRACT_TYPE_LABEL[catRaw] || catRaw;
      // 고용형태 뱃지: 글로벌 CAT_BADGE_CLS 사용
      const catBadgeCls = empCatBadge(catRaw);
      
      // 계약 기간: 실제 계약이 있으면 계약기간, 없으면 등록일~무기한
      // 대표자: 등록일 없으면 고객사 자문계약 시작일 기준
      let cStart;
      if(actualContract){
        cStart = actualContract.contract_start || '-';
        // 갱신예정: 시작일 뒤에 (예정) 표시
        if (actualContract.status === CONTRACT_STATUS.RENEWAL_PENDING && cStart !== '-') {
          cStart += ' (예정)';
        }
      } else if(emp.created_at){
        const _createdDt = new Date(emp.created_at);
        cStart = isNaN(_createdDt.getTime()) ? '-' : fmtLocalDate(_createdDt);
      } else if(_type === 'representative' && coData){
        cStart = coData.contract_start_date || '-';
      } else {
        cStart = '-';
      }
      // 계약 종료일: TERMINATED/TERMINATE_PENDING이면 해지예정일 우선, 없으면 contract_end
      let cEnd;
      if (actualContract && (actualContract.status === CONTRACT_STATUS.TERMINATE_PENDING || actualContract.status === CONTRACT_STATUS.TERMINATED) && actualContract.terminate_date) {
        cEnd = actualContract.terminate_date + (actualContract.status === CONTRACT_STATUS.TERMINATE_PENDING ? ' (예정)' : '');
      } else if (actualContract && actualContract.status === CONTRACT_STATUS.RENEWAL_PENDING && actualContract.contract_end) {
        cEnd = actualContract.contract_end + ' (예정)';
      } else {
        cEnd = actualContract ? (actualContract.contract_end || '무기한') : '무기한';
      }
      
      // 임시저장 항목은 목록 상단 배너에서만 표시 — 목록에서는 미입력으로 처리
      const isPaid   = paidEmpIds.has(emp.id);

      // ④-0 계약상태 배지 (CSS class 사용)
      const _cs = actualContract ? (actualContract.status || CONTRACT_STATUS.ACTIVE) : '';
      let contractStatusBadge;
      if(!actualContract){
        contractStatusBadge = '<span class="badge badge-purple">별도계약</span>';
      } else if(_cs === CONTRACT_STATUS.DOCS_INCOMPLETE){
        contractStatusBadge = '<span class="badge badge-green">유효</span> <span class="badge badge-orange">서류미비</span>';
      } else if(CONTRACT_ACTIVE_STATUSES.includes(_cs)){
        contractStatusBadge = '<span class="badge badge-green">유효</span>';
      } else if(_cs === CONTRACT_STATUS.PENDING){
        contractStatusBadge = '<span class="badge badge-indigo">계약예정</span>';
      } else if(_cs === CONTRACT_STATUS.RENEWAL_PENDING){
        contractStatusBadge = '<span class="badge badge-amber">갱신예정</span>';
      } else if(_cs === CONTRACT_STATUS.TERMINATE_PENDING){
        contractStatusBadge = '<span class="badge badge-red">해지예정</span>';
      } else if(_cs === CONTRACT_STATUS.TERMINATED){
        contractStatusBadge = `<span class="badge badge-gray">${CONTRACT_STATUS_LABEL[CONTRACT_STATUS.TERMINATED]}</span>`;
      } else if(_cs === CONTRACT_STATUS.EXPIRED){
        contractStatusBadge = `<span class="badge badge-gray">${CONTRACT_STATUS_LABEL[CONTRACT_STATUS.EXPIRED]}</span>`;
      } else if(_cs === CONTRACT_STATUS.VOIDED){
        contractStatusBadge = `<span class="badge badge-gray">${CONTRACT_STATUS_LABEL[CONTRACT_STATUS.VOIDED]}</span>`;
      } else if(_cs === CONTRACT_STATUS.RENEWED){
        contractStatusBadge = `<span class="badge badge-blue">${CONTRACT_STATUS_LABEL[CONTRACT_STATUS.RENEWED]}</span>`;
      } else {
        contractStatusBadge = `<span class="badge badge-gray">${CONTRACT_STATUS_LABEL[_cs] || _cs || '알 수 없음'}</span>`;
      }

      // 법정보호휴직자 체크 (산재·육아·61~90일차 출산 → 회사 지급분 없음)
      const _isProtected = _checkPIProtectedLeave(emp.id, yr, mo);

      // ④ 급여입력 여부 배지 (CSS class 사용)
      let statusBadge;
      if(isPaid){
        statusBadge = '<span class="badge badge-green"><i class="fas fa-check-circle"></i> 입력완료</span>';
      } else {
        // 법정보호휴직자 체크 (산재·육아·61~90일차 출산 → 회사 지급분 없음)
        if (_isProtected) {
          statusBadge = '<span class="badge badge-gray"><i class="fas fa-shield-alt"></i> 급여명세서 제외</span>';
        } else {
          statusBadge = '<span class="badge badge-red"><i class="fas fa-exclamation-circle"></i> 미입력</span>';
        }
      }

      // ⑤ 관리 버튼
      let actionBtn;
      const targetEmpId = emp.id;
      const targetContractId = contract ? contract.id : '';
      if(isPaid){
        const paidPid = paidPayrollMap.get(emp.id) || '';
        actionBtn = `<div style="display:inline-flex;gap:4px;align-items:center;flex-wrap:nowrap;">
          <button onclick="openPayslipModal('${paidPid}')"
            class="btn btn-indigo btn-sm" style="width:68px;padding:7px 0;">
            <i class="fas fa-search"></i> 조회
          </button>
          <button onclick="selectPITarget('${targetEmpId}','${targetContractId}')"
            class="btn btn-warning btn-sm" style="width:68px;padding:7px 0;">
            <i class="fas fa-edit"></i> 수정
          </button>
        </div>`;
      } else {
        // 법정보호휴직자는 급여입력 비활성 + 사유 표시
        if (_isProtected) {
          const _reason = _getPIProtectedLeaveReason(emp.id, yr, mo);
          actionBtn = `<div style="display:inline-flex;flex-direction:column;align-items:center;gap:2px;">
            <button disabled class="btn btn-sm" style="background:#e5e7eb;color:#9ca3af;cursor:not-allowed;padding:5px 12px;font-size:11px;">
              <i class="fas fa-shield-alt"></i> 급여입력 제외
            </button>
            <span style="font-size:10px;color:#9ca3af;white-space:nowrap;">${_reason}</span>
          </div>`;
        } else {
          actionBtn = `<button onclick="selectPITarget('${targetEmpId}','${targetContractId}')"
            class="btn btn-danger btn-sm pi-target-action-btn">
            <i class="fas fa-calculator"></i> 급여 입력
          </button>`;
        }
      }

      return `<tr class="pi-target-row">
        <td class="pi-target-name">
          ${emp.name}
        </td>
        <td class="pi-target-gender">${emp.gender==='female'?'여':emp.gender==='male'?'남':'-'}</td>
        <td>
          <span class="badge ${catBadgeCls}">${cat}</span>
        </td>
        <td class="pi-target-contract">
          ${cStart} ~ ${cEnd}
        </td>
        <td style="text-align:center;">${contractStatusBadge}</td>
        <td style="text-align:center;">${statusBadge}</td>
        <td style="text-align:center;">${actionBtn}</td>
      </tr>`;
    }).join('');
  }

  // 섹션 표시 (폼 숨김) + 년월 카드 복원
  document.getElementById('pi-target-list-section').style.display='';
  document.getElementById('pi-form-section').style.display='none';
  _syncPIPeriodSectionVisibility(false);
  // 임시저장 배너: 지급대상 목록 단계에서만 선택 고객사 배너 표시
  const _adbList = document.getElementById('pi-all-draft-banner');
  if(_adbList) _adbList.style.display = 'none';
  if(typeof renderPICoDraftBanner === 'function') renderPICoDraftBanner();
}

/** 대상자 목록 닫기 */
function hidePITargetList(){
  const sec = document.getElementById('pi-target-list-section');
  if(sec) sec.style.display='none';
  // 임시저장 배너는 지급대상 목록 단계에서만 표시 → 목록 닫으면 둘 다 숨김
  const _adb = document.getElementById('pi-all-draft-banner');
  if(_adb) _adb.style.display = 'none';
  const _cdb = document.getElementById('pi-co-draft-banner');
  if(_cdb) _cdb.style.display = 'none';
}

/**
 * 대상자 클릭 → 급여 입력 폼 진입
 * @param {string} empId       - 직원 ID
 * @param {string} contractId  - 계약 ID
 * @param {string|null} draftId - 임시저장 급여 ID (이어 입력 시 전달)
 */
function selectPITarget(empId, contractId, draftId=null){
  let emp      = allEmployees.find(e => e.id === empId);
  const contract = contractId ? allContracts.find(c => c.id === contractId) : null;
  
  // 가상 직원(대표자/등기임원/특수관계인): allEmployees에 없으면 별도 데이터에서 찾기
  let isVirtual = false;
  if(!emp){
    // 대표자: rep_{coId}_{idx} 패턴
    if(empId.startsWith('rep_')){
      const rest = empId.slice(4); // 'rep_' 제거 → 'coId_idx'
      const lastUnderscore = rest.lastIndexOf('_');
      const idx = parseInt(rest.slice(lastUnderscore + 1));
      const coId2 = rest.slice(0, lastUnderscore);
      const co2 = (allCompanies||[]).find(c => c.id === coId2);
      if(co2){
        let reps = [];
        try { reps = typeof co2.representatives === 'string' ? JSON.parse(co2.representatives) : (co2.representatives || []); } catch(e){}
        const rep = reps[idx];
        if(rep && rep.name){
          emp = { id: empId, name: rep.name, company_id: coId2, employment_category: CONTRACT_TYPE.REPRESENTATIVE };
          isVirtual = true;
        }
      }
    }
    // 등기임원
    if(!emp){
      const exec = (allExecutives||[]).find(e => e.id === empId);
      if(exec){
        emp = { id: exec.id, name: exec.name, company_id: exec.company_id, employment_category: CONTRACT_TYPE.EXECUTIVE, position: exec.position };
        isVirtual = true;
      }
    }
    // 특수관계인
    if(!emp){
      const rel = (allRelatedParties||[]).find(r => r.id === empId);
      if(rel){
        emp = { id: rel.id, name: rel.name, company_id: rel.company_id, employment_category: CONTRACT_TYPE.RELATED_PARTY, position: rel.relationship };
        isVirtual = true;
      }
    }
  } else {
    // allEmployees에 있더라도 대표자/등기임원/특수관계인 타입이면 가상 직원 처리
    isVirtual = !contract && (emp.employment_category === CONTRACT_TYPE.REPRESENTATIVE || emp.employment_category === CONTRACT_TYPE.EXECUTIVE || emp.employment_category === CONTRACT_TYPE.RELATED_PARTY);
  }
  
  if(!emp || (!contract && !isVirtual)){ toast('직원 또는 계약 정보를 찾을 수 없습니다.', 'error'); return; }

  const yr = parseInt(document.getElementById('pi-year')?.value);
  const mo = parseInt(document.getElementById('pi-month')?.value);

  // 직원 헤더 업데이트
  // 유효 계약의 contract_type이 현재 고용형태의 정확한 상태를 반영.
  // emp.employment_category는 갱신이 지연될 수 있으므로 contract_type을 우선 사용.
  const catRaw = contract ? (contract.contract_type || emp.employment_category) : (emp.employment_category || '');
  const cat     = CONTRACT_TYPE_LABEL[catRaw] || catRaw || '';
  const catBadgeCls = empCatBadge(catRaw);
  const nameEl  = document.getElementById('pi-form-emp-name');
  const badgeEl = document.getElementById('pi-form-emp-badge');
  if(nameEl)  nameEl.textContent  = `${emp.name} (${yr}년 ${mo}월)`;
  if(badgeEl){ badgeEl.textContent = cat; badgeEl.className = `badge ${catBadgeCls}`; }

  // ── 법정보호휴직 배너 ──
  const _banner = document.getElementById('pi-protected-leave-banner');
  const _bannerText = document.getElementById('pi-protected-leave-text');
  if (_banner && _bannerText) {
    const _leaveInfo = _getPIProtectedLeaveDetail(emp.id, yr, mo);
    if (_leaveInfo.hasLeave) {
      const _typeLabel = _leaveInfo.types.join(', ');
      const _dateRange = _leaveInfo.dateFrom && _leaveInfo.dateTo
        ? `${_leaveInfo.dateFrom}부터 ${_leaveInfo.dateTo}까지의`
        : '해당 월의';
      _bannerText.textContent = `이 직원은 ${_typeLabel} 사유로 ${_dateRange} 급여는 계산에서 제외합니다.`;
      _banner.style.display = '';
    } else {
      _banner.style.display = 'none';
    }
  }

  // 숨김 select 동기화 (기존 loadPIContract 의존)
  const empSel = document.getElementById('pi-employee');
  if(empSel){
    // 옵션이 없으면 동적 추가
    if(![...empSel.options].some(o=>o.value===empId)){
      const opt = document.createElement('option');
      opt.value = empId;
      opt.textContent = emp.name;
      empSel.appendChild(opt);
    }
    // onchange 임시 제거 → value 설정 → 복원
    // (value 변경 시 onchange="loadPIContract()"가 트리거되어 이중 호출 방지)
    const _prevOnchange = empSel.onchange;
    empSel.onchange = null;
    empSel.value = empId;
    // data-type 설정 (가상 직원 감지용 — loadPIContract에서 personType 판별)
    if(isVirtual){
      const _opt = [...empSel.options].find(o => o.value === empId);
      if(_opt){
        if(emp.employment_category === CONTRACT_TYPE.REPRESENTATIVE) _opt.dataset.type = 'representative';
        else if(emp.employment_category === CONTRACT_TYPE.EXECUTIVE) _opt.dataset.type = 'executive';
        else if(emp.employment_category === CONTRACT_TYPE.RELATED_PARTY) _opt.dataset.type = 'related_party';
      }
    }
    empSel.onchange = _prevOnchange;
  }

  // 폼 표시 + 년월 카드 숨김 + 임시저장 배너 숨김 (둘 다)
  document.getElementById('pi-target-list-section').style.display='none';
  document.getElementById('pi-form-section').style.display='';
  _syncPIPeriodSectionVisibility(true);
  // ★ 직원 폼 진입 시 임시저장 배너 숨김 (전 고객사·선택 고객사 모두)
  const _adbHideOnSelect = document.getElementById('pi-all-draft-banner');
  if(_adbHideOnSelect) _adbHideOnSelect.style.display = 'none';
  const _cdbHideOnSelect = document.getElementById('pi-co-draft-banner');
  if(_cdbHideOnSelect) _cdbHideOnSelect.style.display = 'none';

  // 계약 데이터 로드 + 자동입력 (onchange 이중 호출 없이 1회만 실행)
  // → 목록 행에서 선택한 계약 ID를 전달하여 해당 월을 커버하는 계약(해지 계약 포함)을 로드
  loadPIContract(contractId);

  if(draftId){
    // ── '이어 입력': 임시저장 자동 복원 ──
    if(typeof piDraftId !== 'undefined') piDraftId = draftId;
    if(typeof _updatePIDraftDeleteBtn === 'function') _updatePIDraftDeleteBtn();
    setTimeout(() => {
      if(typeof loadPIDraft === 'function') loadPIDraft();
    }, 400);
  } else {
    // 이미 확정 저장된 급여가 있으면 수정 모드로 로드
    const existingPayroll = (allPayrolls||[]).find(p =>
      p.employee_id===empId && p.company_id===currentGlobalCompanyId &&
      p.pay_year===yr && p.pay_month===mo && !p.is_draft
    );
    if(existingPayroll){
      if(typeof editPayroll === 'function') editPayroll(existingPayroll.id);
    } else {
      // ── 신규 입력 모드 진입: 수정 모드 잔존 상태 완전 해제 ──
      // 원상복구 후 목록 복귀 → 미입력 직원 선택 시 이전 piEditPayrollId가 남아
      // 수정 배너·비활성 버튼이 잔존하는 버그 방지
      piEditPayrollId = null;
      _piEditSnapshot = null;
      // pi-edit-banner 제거됨
      const _newDropZone = document.getElementById('pi-upload-drop-zone');
      if(_newDropZone) _newDropZone.style.display = '';
      // 저장 버튼 텍스트 신규 모드로 복원
      const _newSaveBtn = document.querySelector('#page-payroll-input button[onclick="savePI()"]');
      if(_newSaveBtn){
        _newSaveBtn.innerHTML = '<i class="fas fa-save"></i> 급여 저장';
        _newSaveBtn.classList.remove('btn-danger');
        _newSaveBtn.classList.add('btn-primary');
        _newSaveBtn.style.background = '';
      }
      _updatePICancelBtn();
      _updatePIDraftBtnForMode();
      _updatePIBottomBtns();

      // 임시저장 배너 체크 (목록에서 직접 '입력' 클릭한 경우)
      // ※ loadPIContract()에서 _applyPIDefaultWorkDays(true)를 직접 호출하므로
      //    setTimeout 재시도 불필요 — onchange 이중호출·calcPI 중복 문제 근본 수정됨
      const _checkDraft = typeof _checkAndShowPIDraftBanner === 'function';
      if(_checkDraft) _checkAndShowPIDraftBanner(empId, yr, mo);
    }
  }
}

/** 급여 입력 폼에서 대상자 목록으로 돌아가기 */
function backToPITargetList(){
  // 수정 모드 중 이탈 시 → cancelEditPayroll()이 목록 복귀까지 처리하고 종료
  if(typeof piEditPayrollId !== 'undefined' && piEditPayrollId){
    if(typeof cancelEditPayroll === 'function') cancelEditPayroll();
    return; // cancelEditPayroll 내부에서 loadPITargetList() 호출하므로 중복 방지
  }
  // 신규 모드에서 목록으로 복귀
  piContract = null;
  if(typeof clearPIFields === 'function') clearPIFields();
  const card = document.getElementById('pi-contract-card');
  if(card) card.style.display = 'none';
  // 목록 새로고침 후 표시 (내부에서 pi-all-draft-banner 숨김 처리됨)
  loadPITargetList();
  // ※ loadPITargetList() 실패 경로(대상자 없음 등)에서도 배너 복원 보장
  // → loadPITargetList 내 return 전 배너 숨김이 이미 처리되므로 별도 복원 불필요
}

async function loadPIEmployees(){
  const co=currentGlobalCompanyId || document.getElementById('pi-company').value;
  const s=document.getElementById('pi-employee');
  s.innerHTML='<option value="">선택</option>';

  // 등기임원 / 특수관계인 데이터 보장 로드
  if(!allExecutives || allExecutives.length === 0){ await loadExecutives().catch(()=>{}); }
  if(!allRelatedParties || allRelatedParties.length === 0){ await loadRelatedParties().catch(()=>{}); }

  // 일반 직원
  [...allEmployees.filter(e=>e.company_id===co&&(e.status===EMP_STATUS.ACTIVE))].sort((a,b)=>(a.name||'').localeCompare(b.name||'','ko')).forEach(e=>{const _deptPos=[e.department,e.position].filter(v=>v&&v.trim()).join('/');s.innerHTML+=`<option value="${e.id}" data-type="employee">${e.name}${_deptPos?` (${_deptPos})`:''}</option>`;});

  // 대표자 (고객사 representatives에서 추출)
  const coData = (allCompanies||[]).find(c => c.id === co);
  if(coData){
    let reps = [];
    try { reps = typeof coData.representatives === 'string' ? JSON.parse(coData.representatives) : (coData.representatives || []); } catch(e){ reps = []; }
    if(!Array.isArray(reps)) reps = [];
    reps.forEach((r, i) => {
      if(r.name){
        s.innerHTML += `<option value="rep_${co}_${i}" data-type="representative" style="color:#7c3aed;">${r.name} — 대표자</option>`;
      }
    });
  }

  // 등기임원
  (allExecutives||[]).filter(e=>e.company_id===co).sort((a,b)=>(a.name||'').localeCompare(b.name||'','ko')).forEach(e=>{s.innerHTML+=`<option value="${e.id}" data-type="executive" style="color:#4f46e5;">${e.name} (${e.position||'등기임원'}) — 등기임원</option>`;});

  // 특수관계인
  (allRelatedParties||[]).filter(r=>r.company_id===co).sort((a,b)=>(a.name||'').localeCompare(b.name||'','ko')).forEach(r=>{s.innerHTML+=`<option value="${r.id}" data-type="related_party" style="color:#0891b2;">${r.name} (${r.relationship||'특수관계인'}) — 특수관계인</option>`;});

  document.getElementById('pi-contract-card').style.display='none';
  piContract=null;clearPIFields();
}
// ── 연차 현황 표 계산·렌더링 ──
/**
 * 일수 표기 공통 헬퍼 (정수는 1일, 소수는 0.5일·0.25일 — 반올림은 2자리까지만)
 */
function _fmtPIAnnualDay(n){
  const v = Math.round((n||0)*100)/100;
  return (v % 1 === 0 ? v.toFixed(0) : parseFloat(v.toFixed(2))) + '일';
}

/**
 * 잔여연차 공통 계산 — 배지(연차수당)와 연차 사용내역 표가 같은 값을 사용 (2026-09-15)
 * DB 관리대장 remain_days 우선, 없으면 발생연차 + 이월연차 − 누적사용일
 */
function _calcPIAnnualRemain(){
  const empId   = document.getElementById('pi-employee')?.value || '';
  const curYear = parseInt(document.getElementById('pi-year')?.value) || 0;
  const coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value || '';
  const co = (allCompanies||[]).find(c=>c.id===coId);
  const basis = co?.annual_leave_basis || 'fiscal_year';
  const empData = (allEmployees||[]).find(e=>e.id===empId)||{};
  const ledger = (allLeaveLedgers||[]).find(r=>r.employee_id===empId&&Number(r.year)===curYear) || null;

  let monthData=[];
  if(ledger?.month_data){ try{monthData=JSON.parse(ledger.month_data||'[]')}catch(e){monthData=[]} }

  // 입사일: 일용직은 계약 연속성 무관 — hire_date 없으면 이전 계약 포함 최초 계약 시작일 기준
  let hireDate = empData.hire_date || '';
  if(piContract){
    if(!hireDate && piContract.contract_type === CONTRACT_TYPE.DAILY){
      const _allCts = (allContracts||[]).filter(c => c.employee_id === empId && !c.is_draft && c.contract_start);
      const _earliest = _allCts.sort((a,b)=>(a.contract_start||'').localeCompare(b.contract_start||''))[0];
      hireDate = _earliest?.contract_start || piContract.contract_start || '';
    } else if(!hireDate){
      hireDate = piContract.contract_start || '';
    }
  }

  // 발생연차: 일용직(주 15h+)은 근태(개근·출근율 80%) 연동, 그 외 근속 기반
  let totalDays = 0;
  if(piContract && piContract.contract_type === CONTRACT_TYPE.DAILY && typeof calcDailyAnnualLeaveDays === 'function'){
    totalDays = calcDailyAnnualLeaveDays(empId, hireDate, piContract) || 0;
  } else if(typeof calcAnnualLeaveDays === 'function' && hireDate && piContract){
    totalDays = calcAnnualLeaveDays(hireDate, basis, piContract.contract_start || '') ?? 0;
  } else {
    totalDays = piContract ? (parseFloat(piContract.annual_leave_days)||0) : 0;
  }

  // 누적 사용일
  let prevCum = 0;
  if(ledger){
    prevCum = monthData.reduce((s,d)=>s+(parseFloat(d.days)||0),0);
  } else {
    prevCum = (allPayrolls||[]).filter(p=>p.employee_id===empId&&!p.is_draft)
      .reduce((sum,p)=>sum+(parseFloat(p.annual_leave_used)||0),0);
  }

  // 이월연차는 fallback 계산에만 가산 (remain_days에 이미 반영된 값과 중복 방지)
  const carryover = ledger?.carryover_days ? parseFloat(ledger.carryover_days) : 0;
  const remain = (ledger && ledger.remain_days != null)
    ? parseFloat(ledger.remain_days)
    : totalDays + carryover - prevCum;

  // 기준일별 발생연차 헬퍼 (표 요약의 전월/이번달 총 발생일 계산용 — 일용직 분기 포함)
  const totalAt = (refDate) => {
    if(piContract && piContract.contract_type === CONTRACT_TYPE.DAILY) return totalDays;
    if(typeof calcAnnualLeaveDays === 'function' && hireDate){
      const v = calcAnnualLeaveDays(hireDate, basis, refDate);
      if(v != null) return v;
    }
    return totalDays;
  };

  return { empId, curYear, coId, basis, ledger, monthData, hireDate, totalDays, prevCum, carryover, remain, totalAt };
}

// ── 연차 현황 갱신 (사용내역 표·연차수당 자동계산 — 공통 계산 사용, 배지 제거 2026-09-15) ──
function calcAnnualLeaveTable(){
  // 등기임원·대표자·특수관계인: 연차 제외 (근로자 아님)
  // ※ 일용직도 근로기준법 제60조에 따라 1주 15시간 이상 + 계속근로 1년 이상이면 연차 발생
  const _AL_EXCLUDED = new Set([CONTRACT_TYPE.EXECUTIVE, CONTRACT_TYPE.REPRESENTATIVE, CONTRACT_TYPE.RELATED_PARTY]);
  if(!piContract || _AL_EXCLUDED.has(piContract.contract_type)){
    _updatePIAnnualLeaveDetail();
    return;
  }
  // 주 15시간 미만 단시간: 연차 제외 (근로기준법 제18조제3항)
  // 일용직: work_days_per_week=0 저장되므로 5일로 추정 (계약 지속성 인정 시)
  const _dpw = piContract.contract_type === CONTRACT_TYPE.DAILY
    ? (parseFloat(piContract.work_days_per_week) || 5)
    : (parseFloat(piContract.work_days_per_week) || 0);
  const _weeklyH = (parseFloat(piContract.work_hours_per_day)||0) * _dpw;
  if(_weeklyH > 0 && _weeklyH < 15){
    _updatePIAnnualLeaveDetail();
    return;
  }

  // ── 공통 계산 (연차 사용내역 표와 동일 값) ──
  const info = _calcPIAnnualRemain();
  const remain = info.remain;

  // ── 잔여 연차 자동계산 체크박스 ON이면 연차수당 재산정 ──
  if(info.totalDays > 0){
    const _autoChk = document.getElementById('pi-annual-auto-chk');
    if(_autoChk && _autoChk.checked){
      const _amt = _calcAnnualAutoPayAmount(remain);
      setAmountVal('pi-annual-pay', _amt);
      calcPI();
    }
  }

  // ── 연차 사용내역 표 업데이트 ──
  _updatePIAnnualLeaveDetail();
}

/**
 * 잔여 연차 × 통상시급 × 일 소정근로시간 = 연차수당
 * @param {number} remainDays - 잔여 연차일수 (음수이면 0으로 처리)
 * @returns {number} 계산된 연차수당 (원, 정수)
 */
function _calcAnnualAutoPayAmount(remainDays){
  if(!piContract) return 0;
  const days = remainDays || 0;  // 음수 허용 (초과사용 → 퇴직정산 차감)
  const hw   = parseFloat(piContract.hourly_wage)        || 0;  // 통상시급
  const hpd  = parseFloat(piContract.work_hours_per_day) || 8;  // 일 소정근로시간
  return Math.round(days * hw * hpd);
}

/**
 * month_data의 압축 날짜 문자열("3~5일, 15일")을 개별 YYYY-MM-DD로 확장
 */
function _expandALMonthDates(year, month, datesStr){
  const out = [];
  if(!datesStr) return out;
  const mm = String(month).padStart(2,'0');
  for(const part of String(datesStr).split(/[,，、]/)){
    const m = part.trim().match(/^(\d+)(?:~(\d+))?/);
    if(!m) continue;
    const s = parseInt(m[1],10), e = m[2] ? parseInt(m[2],10) : s;
    for(let d = s; d <= e; d++){
      out.push(`${year}-${mm}-${String(d).padStart(2,'0')}`);
    }
  }
  return out;
}

/**
 * 급여입력 페이지의 연차 사용내역 표 업데이트
 * 근로계약의 급여 산정기간(pi-pay-period-start ~ end) 기준으로 연차 사용일을 표로 렌더링
 */
function _updatePIAnnualLeaveDetail(){
  const rowEl = document.getElementById('pi-row-annual-detail');
  const boxEl = document.getElementById('pi-annual-detail-text');
  if(!rowEl || !boxEl) return;

  if(!piContract || piContract.contract_type === CONTRACT_TYPE.EXECUTIVE
      || piContract.contract_type === CONTRACT_TYPE.REPRESENTATIVE
      || piContract.contract_type === CONTRACT_TYPE.RELATED_PARTY){
    rowEl.style.display = 'none';
    return;
  }

  // ── 공통 계산 (배지와 동일 값) ──
  const info = _calcPIAnnualRemain();
  const { monthData, totalDays, prevCum, remain, totalAt } = info;
  const empId = info.empId;
  if(!empId){
    boxEl.innerHTML = '<div class="pi-al-empty">-</div>';
    rowEl.style.display = '';
    return;
  }

  // 급여 산정기간 가져오기
  const ppStart = document.getElementById('pi-pay-period-start')?.value || '';
  const ppEnd   = document.getElementById('pi-pay-period-end')?.value || '';
  if(!ppStart || !ppEnd){
    boxEl.innerHTML = '<div class="pi-al-empty">산정기간 없음</div>';
    rowEl.style.display = '';
    return;
  }

  // ── 이번 급여 산정기간 내 사용일 수집 (압축 날짜 확장 후 날짜 비교) ──
  // 연말을 걸치는 산정기간 보정: 월→연도 매핑 (예: 12/20~1/19 → 12월=시작연도, 1월=종료연도)
  const _ppStartD = new Date(ppStart + 'T00:00:00');
  const _ppEndD   = new Date(ppEnd   + 'T00:00:00');
  const _startM   = _ppStartD.getMonth() + 1;
  const _yearOf = (m) => (m < _startM && _ppEndD.getFullYear() > _ppStartD.getFullYear())
    ? _ppEndD.getFullYear() : _ppStartD.getFullYear();

  const periodRows = [];
  monthData.forEach(md => {
    const month = parseInt(md.month) || 0;
    if(!month) return;
    const expanded = _expandALMonthDates(_yearOf(month), month, md.dates || '');
    const inPeriod = expanded.filter(d => d >= ppStart && d <= ppEnd);
    if(!inPeriod.length) return;
    // 월 사용일수를 개별 날짜에 균등 배분 (반차 등 소수 일수 지원)
    const perDate = expanded.length ? ((parseFloat(md.days) || 0) / expanded.length) : 0;
    inPeriod.forEach(d => periodRows.push({ date: d, days: Math.round(perDate*100)/100, note: md.note || '' }));
  });
  periodRows.sort((a,b) => a.date.localeCompare(b.date));
  const periodUsedDays = periodRows.reduce((s,r)=>s+r.days,0);

  // ── 표시 문자열 구성 ──
  const beforeUsed = prevCum - periodUsedDays;

  // 전월까지 총 발생연차 (산정기간 시작일 기준)
  const totalBefore = totalAt(ppStart);
  // 이번달까지 총 발생연차 (산정기간 종료일 기준)
  const totalAfter = totalAt(ppEnd);

  const _WD = ['일','월','화','수','목','금','토'];

  // ── 요약 표 (사용내역 표 위, 3열) ──
  let html = '';
  if(totalDays > 0){
    const remainCls = remain < 0 ? 'al-neg' : '';
    html = '<table class="pi-al-detail-table pi-al-summary-table"><tbody>'
      + '<tr><th>전월 누적</th><th>이번달 소진</th><th>최종 잔여연차</th></tr>'
      + `<tr><td>${_fmtPIAnnualDay(beforeUsed)} / 총 ${_fmtPIAnnualDay(totalBefore)}</td>`
      + `<td>${_fmtPIAnnualDay(periodUsedDays)} / 총 ${_fmtPIAnnualDay(totalAfter)}</td>`
      + `<td class="${remainCls}">${_fmtPIAnnualDay(remain)}</td></tr>`
      + '</tbody></table>';
  } else {
    html = `<table class="pi-al-detail-table pi-al-summary-table"><tbody><tr><td colspan="3">발생연차 ${totalDays}일</td></tr></tbody></table>`;
  }

  // ── 사용내역 표 렌더링 (3열 균등) ──
  if(periodRows.length){
    html += '<table class="pi-al-detail-table"><thead><tr>'
      + '<th>사용일</th><th>일수</th><th>비고</th>'
      + '</tr></thead><tbody>';
    periodRows.forEach(r => {
      const d = new Date(r.date + 'T00:00:00');
      const dateDisp = `${r.date.slice(5).replace('-','/')} (${_WD[d.getDay()]})`;
      html += `<tr><td class="al-d">${dateDisp}</td><td class="al-n">${_fmtPIAnnualDay(r.days)}</td>`
        + `<td class="al-note">${r.note || ''}</td></tr>`;
    });
    html += `<tr class="al-total"><td>합계</td><td class="al-n">${_fmtPIAnnualDay(periodUsedDays)}</td><td></td></tr>`;
    html += '</tbody></table>';
  } else {
    html += '<div class="pi-al-empty">산정기간 내 연차 사용내역 없음</div>';
  }

  boxEl.innerHTML = html;
  rowEl.style.display = '';
}

/**
 * 급여입력 페이지에서 근태 관리대장 모달 열기 (결근·지각·조퇴)
 */
async function _openAttendanceLedgerFromPayroll(){
  const empId = document.getElementById('pi-employee')?.value || '';
  if(!empId) { toast('직원을 먼저 선택하세요.', 'error'); return; }

  const emp = allEmployees.find(e => e.id === empId);
  if(!emp) { toast('직원 정보를 찾을 수 없습니다.', 'error'); return; }

  const coId = document.getElementById('pi-company')?.value || '';
  if(coId && typeof _atlCompanyId !== 'undefined') {
    window._atlCompanyId = coId;
    try {
      const res = await fetch('../tables/attendance_ledger?company_id=' + coId + '&limit=500');
      const data = await res.json();
      if(typeof window._atlLedgerCache !== 'undefined') {
        window._atlLedgerCache = (data.data || []).filter(r => r.company_id === coId);
      }
    } catch(e) {}
  }

  window._attendanceFromPayroll = { empId, empName: emp.name || '' };
  if(typeof atlOpenLedger === 'function'){
    atlOpenLedger(empId, emp.name || '');
    _watchAttendanceLedgerClose();
  }
}

function _watchAttendanceLedgerClose(){
  const check = setInterval(() => {
    const modal = document.getElementById('atl-ledger-modal');
    if(modal && !modal.classList.contains('open')){
      clearInterval(check);
      _updatePIAttendanceSummary();
    }
  }, 300);
}

/**
 * 근태 관리 요약을 기본값(결근 0일 · 지각 0.0h · 조퇴 0.0h) 표로 초기화
 */
function _resetPIAttendanceSummary(){
  const el = document.getElementById('pi-attendance-summary');
  if(!el) return;
  el.innerHTML =
    '<table class="pi-att-table"><tbody>'
    + '<tr><th>결근</th><th>지각</th><th>조퇴</th><th>추가근무</th></tr>'
    + '<tr><td><div class="pi-att-main">0일</div></td><td><div class="pi-att-main">0.0h</div></td><td><div class="pi-att-main">0.0h</div></td><td><div class="pi-att-main">0.0h</div></td></tr>'
    + '</tbody></table>';
  // 근태 차감 내역 초기화
  const ded = document.getElementById('pi-att-deduction-summary');
  if(ded){ ded.style.display = 'none'; ded.innerHTML = ''; }
  _setPIOtAutoDisp(null);
}

/**
 * 근태 차감 내역 요약 — 근태 관리 표 아래에 결근·지각·조퇴로 차감되는 항목·시간·금액 표시
 * calcPI가 채워둔 pi-ded-* 표시값에서 마이너스 항목만 수집 (2026-09-17)
 */
function _updatePIAttDeductionSummary(){
  const box = document.getElementById('pi-att-deduction-summary');
  if(!box) return;
  const read = (hId, pId) => {
    const hEl = document.getElementById(hId);
    const pEl = document.getElementById(pId);
    const h = hEl ? (hEl.value || '').trim() : '';
    const p = pEl ? (pEl.value || '').trim() : '';
    const _amt = s => parseFloat(String(s).replace(/[^0-9.\-]/g, '')) || 0;
    // 시간 또는 금액이 실제로 음수(차감 발생)일 때만 포함 (-0h 등 초기값 제외)
    if(_amt(h) < 0 || _amt(p) < 0) return { h, p };
    return null;
  };
  const rows = [];
  const _n = read('pi-ded-normal-hours-disp',  'pi-ded-normal-pay-disp');
  if(_n){
    // 차감 일반근로 산식 힌트 (자동산출 패널에서 이동 — 2026-09-17)
    const _fEl = document.getElementById('pi-ded-normal-formula');
    const _hint = (_fEl && String(_fEl.textContent || '').trim())
      ? `<div class="pi-att-ded-hint">${_fEl.textContent.trim()}</div>` : '';
    rows.push({ label:'기본급 차감 (결근·지각·조퇴)', h:_n.h, p:_n.p, hint:_hint });
  }
  const _lh = read('pi-ded-legalhol-hours-disp','pi-ded-legalhol-pay-disp');
  if(_lh) rows.push({ label:'공휴일 고정근로 차감', h:_lh.h, p:_lh.p, hint:'' });
  const _ot = read('pi-ded-ot-hours-disp',     'pi-ded-ot-pay-disp');
  if(_ot) rows.push({ label:'고정 연장근로 차감', h:_ot.h, p:_ot.p, hint:'' });
  const _nt = read('pi-ded-night-hours-disp',  'pi-ded-night-pay-disp');
  if(_nt) rows.push({ label:'고정 야간근로 차감', h:_nt.h, p:_nt.p, hint:'' });
  const _hl = read('pi-ded-hol-hours-disp',    'pi-ded-hol-pay-disp');
  if(_hl) rows.push({ label:'고정 휴일근로 차감', h:_hl.h, p:_hl.p, hint:'' });

  if(!rows.length){
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.innerHTML =
    rows.map(r => `<div><div class="pi-row pi-att-ded-row"><label>${r.label}</label><span class="pi-att-ded-val">${r.p} (${r.h})</span></div>${r.hint || ''}</div>`).join('');
  box.style.display = '';
}

/**
 * 근태 관리대장의 추가근무 항목 → 추가 연장/야간/휴일 시간 분류 (급여 산정기간 내)
 * - 공휴일·계약상 휴무일(주휴일 등) → 휴일근로
 * - 그 외: 22:00~06:00 겹침 → 야간근로, 나머지 → 연장근로
 */
function _calcPIOvertimeHours(){
  const ppStart = document.getElementById('pi-pay-period-start')?.value || '';
  const ppEnd   = document.getElementById('pi-pay-period-end')?.value || '';
  const empId   = document.getElementById('pi-employee')?.value || '';
  const yr = parseInt(document.getElementById('pi-year')?.value) || 0;
  let entries = [];
  if(typeof window._atlLedgerCache !== 'undefined' && Array.isArray(window._atlLedgerCache)){
    window._atlLedgerCache.filter(l => l.employee_id === empId).forEach(ledger => {
      try { entries = entries.concat(JSON.parse(ledger.month_data || '[]')); } catch(e) {}
    });
  }
  let holSet = new Set();
  if (typeof getKoreanHolidays === 'function') { try { holSet = new Set(getKoreanHolidays(yr)); } catch(e){} }
  const dpw = piContract ? (parseFloat(piContract.work_days_per_week) || 5) : 5;
  const _toMin = t => { const m = String(t||'').match(/^(\d{1,2}):(\d{2})/); return m ? (+m[1])*60 + (+m[2]) : 0; };
  let otH = 0, nightH = 0, holH = 0; const details = [];
  entries.forEach(e => {
    if(e.type !== 'overtime') return;
    if(!e.date || (ppStart && e.date < ppStart) || (ppEnd && e.date > ppEnd)) return;
    const total = _toMin(e.otEnd) - _toMin(e.otStart);
    if(total <= 0) return;
    const net = Math.max(0, total - Math.max(0, _toMin(e.otBreakEnd) - _toMin(e.otBreakStart)));
    if(net <= 0) return;
    const dow = new Date(e.date + 'T00:00:00').getDay();
    const isOffDay = holSet.has(e.date) || (dpw >= 6 ? dow === 0 : (dow === 0 || dow === 6));
    const s = _toMin(e.otStart), en = _toMin(e.otEnd);
    let night = Math.max(0, Math.min(en, 24*60) - Math.max(s, 22*60))
              + Math.max(0, Math.min(en, 6*60) - Math.max(s, 0));
    if(night > net) night = net;
    const day = net - night;
    if(isOffDay) holH += net / 60; else { otH += day / 60; nightH += night / 60; }
    const brkTxt = (e.otBreakStart && e.otBreakEnd) ? ` · 휴게 ${e.otBreakStart}~${e.otBreakEnd}` : '';
    details.push(`${(e.date||'').slice(5).replace('-','/')} ${e.otStart||''}~${e.otEnd||''}${brkTxt}`);
  });
  const _r1 = h => Math.round(h*10)/10;
  return { otH:_r1(otH), nightH:_r1(nightH), holH:_r1(holH), total:_r1(otH+nightH+holH), details };
}

/** 추가 연장/야간/휴일근로 자동 표시 갱신 (근태 관리 아래 readonly 행 — 금액(시간), 추가근무 없으면 숨김) */
function _setPIOtAutoDisp(info){
  const rowsEl = document.getElementById('pi-ot-auto-rows');
  if(!info || info.total <= 0){
    if(rowsEl) rowsEl.style.display = 'none';
    return;
  }
  if(rowsEl) rowsEl.style.display = '';
  const _fmtH = h => (Math.round(h*10)/10).toFixed(1) + 'h';
  const _readPay = id => {
    const el = document.getElementById(id);
    if(!el) return 0;
    const raw = (el.value !== undefined ? el.value : (el.textContent || '')) || '';
    return parseFloat(raw.replace(/[^0-9]/g,'')) || 0;
  };
  const setTxt = (id, payId, h) => {
    const el = document.getElementById(id);
    if(!el) return;
    const pay = _readPay(payId);
    el.textContent = (pay > 0 ? won(pay) : '0원') + ' (' + _fmtH(h) + ')';
  };
  setTxt('pi-ot-auto-disp',    'pi-ot-pay-disp',    info.otH);
  setTxt('pi-night-auto-disp', 'pi-night-pay-disp', info.nightH);
  setTxt('pi-hol-auto-disp',   'pi-hol-pay-disp',   info.holH);
}

/**
 * 근태 관리대장 추가근무 실적 → 추가 연장/야간/휴일 근로시간 자동 입력 (readonly 표시)
 * 캐시가 없으면 근태 관리대장 데이터를 먼저 불러온다.
 */
async function _applyPIOvertimeAutoFill(){
  const empId = document.getElementById('pi-employee')?.value || '';
  // 무계약 인원(대표자·등기임원·특수관계인): 근태 연동 없음 (2026-09-18)
  if(piContract && piContract.is_virtual){
    _setPIOtAutoDisp(null);
    return;
  }
  if(!empId || !piContract){
    _setPIOtAutoDisp(null);
    return;
  }
  if(!(typeof window._atlLedgerCache !== 'undefined' && Array.isArray(window._atlLedgerCache) && window._atlLedgerCache.length)){
    const coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value || '';
    try {
      const res = await fetch(`../tables/attendance_ledger?company_id=${coId}&limit=1000`);
      if(res.ok){
        const j = await res.json();
        window._atlLedgerCache = (j.data || j || []).filter(r => r.company_id === coId);
      } else { window._atlLedgerCache = []; }
    } catch(e){ window._atlLedgerCache = []; }
  }
  // 근태 기록 로드 후 근로일수·총근로시간도 결근 반영 재계산 (readonly 자동계산)
  if(typeof _applyPIDefaultWorkDays === 'function') _applyPIDefaultWorkDays(true);
  const info = _calcPIOvertimeHours();
  const setVal = (id, v) => { const el = document.getElementById(id); if(el) el.value = v; };
  setVal('pi-ot-hours',    info.otH);
  setVal('pi-night-hours', info.nightH);
  setVal('pi-hol-hours',   info.holH);
  if(typeof calcPITotalHours === 'function') calcPITotalHours();
  if(typeof calcPI === 'function') calcPI();
  _setPIOtAutoDisp(info); // 금액 산출 후 표시 갱신 (금액(시간))
}

function _updatePIAttendanceSummary(){
  const ctx = window._attendanceFromPayroll;
  if(!ctx) return;
  const empId = ctx.empId;

  // 급여 산정기간 가져오기
  const ppStart = document.getElementById('pi-pay-period-start')?.value || '';
  const ppEnd   = document.getElementById('pi-pay-period-end')?.value || '';

  let entries = [];
  if(typeof window._atlLedgerCache !== 'undefined'){
    const ledgers = window._atlLedgerCache.filter(l => l.employee_id === empId);
    ledgers.forEach(ledger => {
      try { entries = entries.concat(JSON.parse(ledger.month_data || '[]')); } catch(e) {}
    });
  }

  // ── 출산휴가 일차 자동계산: 전체 기록에서 실제 사용일 순번 = n일차 ──
  // 분할 사용(중간 공백) 시에도 실제 사용된 날짜만 카운트 (달력 일수 아님)
  // 90일 이상 간격이면 별도 출산휴가로 간주하여 순번 리셋
  const _maternityDayMap = (() => {
    const matEntries = entries.filter(e => e.type === 'absent' && e.absentType === 'maternity_paid');
    if (!matEntries.length) return null;
    // 모든 maternity_paid 날짜를 개별 날짜로 전개
    let allDates = [];
    matEntries.forEach(e => {
      const expanded = (typeof _atlExpandDateRange === 'function')
        ? _atlExpandDateRange(e.date, e.dateTo || '')
        : [e.date];
      allDates = allDates.concat(expanded);
    });
    if (!allDates.length) return null;
    // 중복 제거 + 정렬
    allDates = [...new Set(allDates)].sort();
    // 90일 이상 공백이면 새 출산휴가로 간주하여 순번 리셋
    const map = new Map();
    let dayNum = 0;
    for (let i = 0; i < allDates.length; i++) {
      if (i > 0) {
        const gap = Math.floor((new Date(allDates[i]) - new Date(allDates[i-1])) / 86400000);
        if (gap > 90) dayNum = 0; // 새 출산휴가 기간
      }
      dayNum++;
      map.set(allDates[i], dayNum);
    }
    return map;
  })();
  const _maternityDayNumber = (dateStr) => {
    if (!_maternityDayMap || !dateStr) return null;
    return _maternityDayMap.get(dateStr) || null;
  };

  // 급여 산정기간 이전 항목 (소급)
  const retroEntries = ppStart
    ? entries.filter(e => (e.date||'') < ppStart)
    : [];
  let retroAbsentDays = 0, retroAbsentData = [];
  let retroLateCount = 0, retroEarlyCount = 0;
  let retroLateData = [], retroEarlyData = [];
  retroEntries.forEach(e => {
    if(e.type === 'absent'){
      const dates = typeof _atlExpandDateRange==='function' ? _atlExpandDateRange(e.date, e.dateTo||'') : [e.date];
      retroAbsentDays += dates.length;
      const entry = { date: e.date, type: e.absentType||'unauthorized', rate: e.rate||0, dateTo: e.dateTo||'', retro: true };
      if (e.absentType === 'maternity_paid') entry.dayNumber = _maternityDayNumber(e.date);
      retroAbsentData.push(entry);
    } else if(e.type === 'late'){
      retroLateCount++;
      retroLateData.push({ date: e.date, time: e.time||'' });
    } else if(e.type === 'earlyleave'){
      retroEarlyCount++;
      retroEarlyData.push({ date: e.date, time: e.time||'' });
    }
  });

  // 급여 산정기간 내 날짜만 필터
  const monthEntries = ppStart && ppEnd
    ? entries.filter(e => (e.date||'') >= ppStart && (e.date||'') <= ppEnd)
    : entries;

  let absentDays = 0, lateCount = 0, earlyCount = 0;
  let absentDates = [], absentData = [], lateData = [], earlyData = [];
  monthEntries.forEach(e => {
    if(e.type === 'absent'){
      const dates = typeof _atlExpandDateRange === 'function' ? _atlExpandDateRange(e.date, e.dateTo||'') : [e.date];
      absentDays += dates.length;
      absentDates.push(...dates);
      const entry = { date: e.date, type: e.absentType||'unauthorized', rate: e.rate||0, dateTo: e.dateTo||'' };
      if (e.absentType === 'maternity_paid') entry.dayNumber = _maternityDayNumber(e.date);
      absentData.push(entry);
    } else if(e.type === 'late'){
      lateCount++;
      lateData.push({ date: e.date, time: e.time||'' });
    } else if(e.type === 'earlyleave'){
      earlyCount++;
      earlyData.push({ date: e.date, time: e.time||'' });
    }
  });

  const absDatesEl = document.getElementById('pi-absent-dates');
  const absDataEl  = document.getElementById('pi-absent-data');
  const earlyEl    = document.getElementById('pi-earlyleave-data');
  const lateEl     = document.getElementById('pi-late-data');
  if(absDatesEl) absDatesEl.value = [...new Set(absentDates)].sort().join(',');
  if(absDataEl)  absDataEl.value  = JSON.stringify(absentData);
  if(earlyEl)    earlyEl.value    = JSON.stringify(earlyData);
  if(lateEl)     lateEl.value     = JSON.stringify(lateData);

  const summaryEl = document.getElementById('pi-attendance-summary');
  if(summaryEl){
    // 결근·지각·조퇴 → 3열2행 표 (컬러 스타일 제거 — 2026-09-17)
    const absentLabels = { unauthorized:'무단(무급)', sick_unpaid:'병가(무급)', sick_paid:'병가(유급)', industrial:'산재', menstrual:'생리휴가(무급)', maternity_paid:'출산(유급)', maternity_unpaid:'출산(무급)', paternity_paid:'배우자출산(유급)', childcare_leave:'육아휴직', family_care:'가족돌봄휴직', approved_unpaid:'사전승인 무급휴가', layoff_leave:'휴업(회사사정)' };
    const absentItems = absentData.map(a => {
      const t = a.type || 'unauthorized';
      const d = (a.date||'').replace(/^\d{4}-/, '');
      return `${d} ${absentLabels[t] || t}`;
    });
    // 상세내역: 한 줄에 한 항목씩 (값 아래 줄) — 2026-09-17
    const _detailHtml = items => items.length
      ? items.map(x => `<div class="pi-att-detail">${x}</div>`).join('')
      : '';
    const absentCell = `<div class="pi-att-main">${absentDays > 0 ? `${absentDays}일` : '0일'}</div>${_detailHtml(absentItems)}`;
    // 지각: 총 시간 (스케줄 정상 출근시각 대비 — 2026-09-15 정합성 수정)
    const _lateH = (typeof _getPILateHours === 'function') ? _getPILateHours() : 0;
    const lateItems = lateData.map(e => `${(e.date||'').replace(/^\d{4}-/,'')} ${String(e.time||'').trim()}`.trim());
    const lateCell = `<div class="pi-att-main">${lateCount > 0 ? (_lateH > 0 ? `${_lateH.toFixed(1)}h` : '0.0h') : '0.0h'}</div>${_detailHtml(lateItems)}`;
    // 조퇴: 총 시간 (스케줄 정상 퇴근시각 대비)
    const _earlyH = (typeof _getPIEarlyLeaveHours === 'function') ? _getPIEarlyLeaveHours() : 0;
    const earlyItems = earlyData.map(e => `${(e.date||'').replace(/^\d{4}-/,'')} ${String(e.time||'').trim()}`.trim());
    const earlyCell = `<div class="pi-att-main">${earlyCount > 0 ? (_earlyH > 0 ? `${_earlyH.toFixed(1)}h` : '0.0h') : '0.0h'}</div>${_detailHtml(earlyItems)}`;
    // 추가근무: 근태 관리대장 항목 집계 (연장·야간·휴일 합산)
    const _otInfo = _calcPIOvertimeHours();
    const _otMain = _otInfo.total > 0 ? _otInfo.total.toFixed(1) + 'h' : '0.0h';
    const _otDetail = _otInfo.details.length
      ? _otInfo.details.map(x => `<div class="pi-att-detail">${x}</div>`).join('')
      : '';
    const otCell = `<div class="pi-att-main">${_otMain}</div>${_otDetail}`;
    summaryEl.innerHTML =
      '<table class="pi-att-table"><tbody>'
      + '<tr><th>결근</th><th>지각</th><th>조퇴</th><th>추가근무</th></tr>'
      + `<tr><td>${absentCell}</td><td>${lateCell}</td><td>${earlyCell}</td><td>${otCell}</td></tr>`
      + '</tbody></table>';
    // ── 추가 근로시간 자동 입력 (hidden + readonly 표시) ──
    const _setOtVal = (id, v) => { const el = document.getElementById(id); if(el) el.value = v; };
    _setOtVal('pi-ot-hours',    _otInfo.otH);
    _setOtVal('pi-night-hours', _otInfo.nightH);
    _setOtVal('pi-hol-hours',   _otInfo.holH);
    // ── 소급 근태 항목 표시 ──
    const retroAbsDatesEl = document.getElementById('pi-retro-absent-dates');
    const retroAbsDataEl  = document.getElementById('pi-retro-absent-data');
    const retroLateEl     = document.getElementById('pi-retro-late-data');
    const retroEarlyEl    = document.getElementById('pi-retro-earlyleave-data');
    // 소급 결근 hidden
    if(retroAbsDatesEl) retroAbsDatesEl.value = retroAbsentData.map(a => a.date).join(',');
    if(retroAbsDataEl)  retroAbsDataEl.value  = JSON.stringify(retroAbsentData);
    // 소급 지각/조퇴 hidden (시간 정보 포함 배열)
    if(retroLateEl)     retroLateEl.value     = JSON.stringify(retroLateData);
    if(retroEarlyEl)    retroEarlyEl.value    = JSON.stringify(retroEarlyData);

    const hasRetro = retroAbsentDays > 0 || retroLateCount > 0 || retroEarlyCount > 0;
    if(hasRetro){
      const retroParts = [];
      if(retroAbsentDays > 0){
        const retroBadge = retroAbsentData.map(a => {
          const d = (a.date||'').replace(/^\d{4}-/, '');
          const label = absentLabels[a.type] || a.type || '무단(무급)';
          return `<span style="font-size:10px;padding:1px 5px;border-radius:4px;margin:1px 2px;background:#fef3c7;color:#92400e;white-space:nowrap;">소급 ${d} ${label}</span>`;
        }).join('');
        retroParts.push(`<span style="color:#b45309;font-weight:600;">소급 결근 ${retroAbsentDays}일</span> ${retroBadge}`);
      }
      if(retroLateCount > 0){
        retroParts.push(`<span style="color:#b45309;font-weight:600;">소급 지각 ${retroLateCount}회</span>`);
      }
      if(retroEarlyCount > 0){
        retroParts.push(`<span style="color:#b45309;font-weight:600;">소급 조퇴 ${retroEarlyCount}회</span>`);
      }
      const retroLine = document.getElementById('pi-retro-attendance-row');
      if(retroLine){
        retroLine.style.display = '';
        const retroText = document.getElementById('pi-retro-attendance-text');
        if(retroText) retroText.innerHTML = retroParts.join(' · ');
      }
    } else {
      const retroLine2 = document.getElementById('pi-retro-attendance-row');
      if(retroLine2) retroLine2.style.display = 'none';
    }
  }
  // ── 법정보호휴직 변경 시 배너·산정기간 갱신 ──
  const _yr2 = parseInt(document.getElementById('pi-year')?.value);
  const _mo2 = parseInt(document.getElementById('pi-month')?.value);
  if (ctx && ctx.empId && _yr2 && _mo2) {
    const _banner = document.getElementById('pi-protected-leave-banner');
    const _bannerText = document.getElementById('pi-protected-leave-text');
    if (_banner && _bannerText) {
      const _leaveInfo = _getPIProtectedLeaveDetail(ctx.empId, _yr2, _mo2);
      if (_leaveInfo.hasLeave) {
        const _typeLabel = _leaveInfo.types.join(', ');
        const _dateRange = _leaveInfo.dateFrom && _leaveInfo.dateTo
          ? `${_leaveInfo.dateFrom}부터 ${_leaveInfo.dateTo}까지의`
          : '해당 월의';
        _bannerText.textContent = `이 직원은 ${_typeLabel} 사유로 ${_dateRange} 급여는 계산에서 제외합니다.`;
        _banner.style.display = '';
      } else {
        _banner.style.display = 'none';
      }
    }
  }
  _refreshPIPayPeriodDisplay();
  // ── 주휴·차감·보수월액 전면 재계산 ──
  if(typeof calcPITotalHours === 'function') calcPITotalHours();
  calcPI();
  _setPIOtAutoDisp(_calcPIOvertimeHours()); // 금액 산출 후 표시 갱신 (금액(시간))
  window._attendanceFromPayroll = null;
}

/**
 * 급여입력 페이지에서 연차휴가 관리대장 모달 열기
 */
async function _openLedgerFromPayroll(){
  const empId = document.getElementById('pi-employee')?.value || '';
  if(!empId) { toast('직원을 먼저 선택하세요.', 'error'); return; }

  const emp = allEmployees.find(e => e.id === empId);
  if(!emp) { toast('직원 정보를 찾을 수 없습니다.', 'error'); return; }

  const curYear = parseInt(document.getElementById('pi-year')?.value) || new Date().getFullYear();

  // 급여입력 컨텍스트 저장
  window._ledgerFromPayroll = true;

  // 연차 관리 페이지와 동일한 모달 열기
  if(typeof openLeaveLedger === 'function'){
    await openLeaveLedger(empId, emp.name || '', curYear);
  }
}

/**
 * 관리대장 저장 후 급여입력 페이지 연차 표시 갱신 (saveLeaveLedger에서 호출됨)
 */
function _onLedgerSavedFromPayroll(){
  if(window._ledgerFromPayroll){
    // saveLeaveLedger에서 allLeaveLedgers 캐시 이미 갱신됨 → DB remain_days 즉시 반영
    _updatePIAnnualLeaveDetail();
    if(typeof calcAnnualLeaveTable === 'function') calcAnnualLeaveTable();
    // 연차 변경 시 연차수당·지급총액 재계산
    if (typeof calcPI === 'function') calcPI();
    window._ledgerFromPayroll = false;
  }
}

/**
 * 연차수당 자동계산 체크박스 토글 핸들러
 * - 체크 ON : 잔여연차 기반 자동계산 → pi-annual-pay 세팅 + readonly 스타일
 * - 체크 OFF: 직접 입력 모드 복귀 (값 유지, readonly 해제)
 */
function onAnnualAutoChkChange(){
  const chk     = document.getElementById('pi-annual-auto-chk');
  const payEl   = document.getElementById('pi-annual-pay');
  if(!chk || !payEl) return;

  if(chk.checked){
    // 잔여 연차: 공통 계산 사용 (배지 제거 — 2026-09-15)
    const remain = (_calcPIAnnualRemain()?.remain) || 0;
    const amt = _calcAnnualAutoPayAmount(remain);
    setAmountVal('pi-annual-pay', amt);
    // readonly 스타일
    payEl.readOnly = true;
    payEl.classList.add('pi-input-readonly');
    calcPI();
  } else {
    // 직접 입력 모드 복귀
    payEl.readOnly = false;
    payEl.classList.remove('pi-input-readonly');
  }
}

/**
 * 주급 일용직: 해당 월의 실제 급여 반영 기간(주급 지급 주기 전체 범위)을 반환한다.
 * - 각 지급 주기 = [산정기간 시작요일(periodWeekday) ~ 지급요일(payWeekday)] (같은 주)
 * - 해당 월에 지급일(요일 W)이 존재하는 모든 주기를 합친 전체 범위 [최초 주기 시작일 ~ 마지막 지급일]
 * - pay_period_weekday 미지정(null)이면 지급일 전일을 시작요일로 간주 (기존 자동 규칙 유지)
 * - 형식: 'YYYY.MM.DD~YYYY.MM.DD' (실패 시 null)
 */
function _piWeeklyRangeStr(piContract, yr, mo){
  if(!piContract) return null;
  const W = parseInt(piContract.pay_weekday);
  if(isNaN(W) || W < 0 || W > 6) return null;
  const S = (piContract.pay_period_weekday != null && piContract.pay_period_weekday >= 0 && piContract.pay_period_weekday <= 6)
    ? parseInt(piContract.pay_period_weekday) : ((W + 6) % 7); // 자동: 지급일 전일
  const lastDay = new Date(yr, mo, 0).getDate();
  let firstPay = null, lastPay = null;
  for(let d = 1; d <= lastDay; d++){
    if(new Date(yr, mo - 1, d).getDay() === W){
      if(firstPay === null) firstPay = d;
      lastPay = d;
    }
  }
  if(firstPay === null) return null;
  const start = new Date(yr, mo - 1, firstPay);
  start.setDate(start.getDate() - ((W - S + 7) % 7));
  const end = new Date(yr, mo - 1, lastPay);
  const f = d => `${d.getFullYear()}.${String(d.getMonth()+1).padStart(2,'0')}.${String(d.getDate()).padStart(2,'0')}`;
  return `${f(start)}~${f(end)}`;
}

function loadPIContract(contractId){
  _piContractLoading = true;  // setPIPayType 내 calcPI 중복 호출 방지 시작
  // 기타수당 동적 항목 초기화 (직원 변경 시 이전 항목 잔류 방지)
  if(typeof _restorePIEtcAllowanceItems === 'function') _restorePIEtcAllowanceItems([]);
  const empSel = document.getElementById('pi-employee');
  const empId = empSel?.value;
  const card=document.getElementById('pi-contract-card');
  if(!empId){card.style.display='none';piContract=null;_piContractLoading=false;return;}

  // 선택된 옵션의 data-type 확인 (등기임원/특수관계인 여부)
  const selectedOption = empSel?.selectedOptions?.[0];
  const personType = selectedOption?.dataset?.type || 'employee';

  // ── 가상 직원(대표자/등기임원/특수관계인): 실제 근로계약이 있는지 먼저 확인 ──
  if(personType === 'executive' || personType === 'representative' || personType === 'related_party'){
    // 실제 employees 테이블에서 이름으로 매칭 → 유효 계약 있으면 일반 직원처럼 처리
    const empName = (allEmployees.find(e => e.id === empId) || {}).name || '';
    if(empName){
      const matchedEmp = allEmployees.find(e => e.company_id === currentGlobalCompanyId && e.name === empName && e.id !== empId);
      if(matchedEmp){
        const matchedCt = allContracts.find(c =>
          c.employee_id === matchedEmp.id && !c.is_draft && !c.is_voided_by_amend &&
          (c.status === CONTRACT_STATUS.ACTIVE || c.status === CONTRACT_STATUS.DOCS_INCOMPLETE || c.status === CONTRACT_STATUS.PENDING)
        );
        if(matchedCt){
          // 유효 계약 발견 → 일반 직원 경로로 진행 (empId를 실제 employee.id로 교체)
          const _empSel = document.getElementById('pi-employee');
          if(_empSel) _empSel.value = matchedEmp.id;
          piContract = null; // 아래 일반 경로에서 재할당
          _piContractLoading = false;
          _setupManualFields(false); // 수동 입력 필드 숨김
          card.style.display = '';
          // 일반 경로로 fall-through
          return loadPIContract();
        }
      }
    }

    // 실제 계약 없음 → 가상 계약 생성 + 수동 입력 필드 표시
    const _coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
    piContract = {
      id: null, employee_id: empId, company_id: _coId || '',
      contract_type: personType === 'executive' ? CONTRACT_TYPE.EXECUTIVE : personType === 'representative' ? CONTRACT_TYPE.REPRESENTATIVE : CONTRACT_TYPE.RELATED_PARTY,
      contract_start: '', contract_end: '',
      hourly_wage: 0, base_salary: 0, daily_wage: 0, weekly_holiday_pay: 0,
      annual_salary: 0, monthly_salary_agreed: 0,
      work_hours_per_day: 8, work_days_per_week: 5, work_days_per_month: 0,
      position_allowance: 0, transportation_allowance: 0, meal_allowance: 0,
      research_allowance: 0, communication_allowance: 0, fitness_allowance: 0,
      self_dev_allowance: 0, book_allowance: 0, overseas_allowance: 0,
      remote_area_allowance: 0, site_allowance: 0, skill_allowance: 0, license_allowance: 0,
      is_virtual: true, _personType: personType
    };
    // 계약정보 카드: 카드 자체는 유지, 계약정보 버튼 비활성화 + 무계약 안내 문구 (2026-09-18)
    card.style.display = '';
    const _ciBtn = card ? card.querySelector('button') : null;
    if(_ciBtn) _ciBtn.disabled = true;
    const _ci = document.getElementById('pi-contract-info');
    if(_ci){
      _ci.innerHTML = '<span style="color:#9a3412;font-weight:600;">체결된 근로계약이 없습니다.</span>' +
        '<br><span style="color:#6b7280;">근로자성을 인정받기 위해서는 근로계약을 별도로 작성해야 합니다.</span>';
    }
    // 수동 입력 필드 표시
    _setupManualFields(true);
    // 정기 지급항목 잠금 해제 (직전 계약 직원의 readonly 잔재 제거 — 2026-09-18)
    if(typeof _setPIContractReadonly === 'function') _setPIContractReadonly(false);
    // 비과세 항목 한도 힌트 갱신 (회사 선택 시점에는 폼이 숨겨져 offsetParent 판정 불가 → 여기서 재실행)
    if(typeof _updatePITaxExemptHints === 'function') _updatePITaxExemptHints();
    // 근로계약서의 급여일 우선, 없으면 회사 설정
    const _co = allCompanies.find(c => c.id === _coId);
    const _ppMo = piContract?.pay_period_month || _co?.pay_period_month || 'current_month';
    const _ppDay = parseInt(piContract?.pay_period_day) || parseInt(_co?.pay_period_day) || 1;
    const yr = parseInt(document.getElementById('pi-year')?.value) || new Date().getFullYear();
    const mo = parseInt(document.getElementById('pi-month')?.value) || (new Date().getMonth() + 1);
    const _isJeon = _ppMo === 'prev_month';
    const _sMo = _isJeon ? (mo === 1 ? 12 : mo - 1) : mo;
    const _sYr = (_isJeon && mo === 1) ? yr - 1 : yr;
    const _eDate = new Date(_sYr, _sMo - 1, _ppDay);
    _eDate.setMonth(_eDate.getMonth() + 1);
    _eDate.setDate(_eDate.getDate() - 1);
    document.getElementById('pi-pay-period-start').value = `${_sYr}-${String(_sMo).padStart(2,'0')}-${String(_ppDay).padStart(2,'0')}`;
    document.getElementById('pi-pay-period-end').value = fmtLocalDate(_eDate);
    // ── 무계약 전용: 월 약정임금 직접 입력, 근태·근로실적·연차·고용보험 제외 (2026-09-18) ──
    _applyPIPayDate(true); // 지급일 직접 입력 (readonly 해제 + 계약 배지 숨김)
    { const _pdEl = document.getElementById('pi-paydate'); if(_pdEl) _pdEl.value = ''; }
    { const _maEl = document.getElementById('pi-monthly-agreed-input'); if(_maEl) _maEl.value = ''; }
    document.getElementById('pi-tax-dependents-input').value = 1;
    // 근로실적·근태 관련 값 초기화 (무계약: 미사용)
    ['pi-work-days','pi-total-hours','pi-ot-hours','pi-night-hours','pi-hol-hours',
     'pi-absent-dates','pi-retro-absent-dates','pi-base','pi-weekly-hol'
    ].forEach(id=>{ const el = document.getElementById(id); if(el) el.value = ''; });
    ['pi-absent-data','pi-earlyleave-data','pi-late-data',
     'pi-retro-absent-data','pi-retro-late-data','pi-retro-earlyleave-data'
    ].forEach(id=>{ const el = document.getElementById(id); if(el) el.value = '[]'; });
    // 연차수당 자동계산 체크 해제 + 값 초기화 (무계약: 연차 미적용)
    { const _chk = document.getElementById('pi-annual-auto-chk'); if(_chk) _chk.checked = false; }
    { const _ap = document.getElementById('pi-annual-pay');
      if(_ap){ _ap.readOnly = false; _ap.classList.remove('pi-input-readonly'); _ap.value = ''; } }
    // 확정액 기준 4대보험 입력값 초기화 (고용보험은 가입대상 아님)
    ['pi-pension-fixed','pi-health-fixed','pi-ltcare-fixed','pi-employ-fixed'].forEach(id=>{ const el = document.getElementById(id); if(el) el.value = ''; });
    _piContractLoading = false;
    calcPI();
    return;
  }

  // 유효 계약 후보를 모두 수집한 뒤, 복수일 경우 contract_start가 가장 최근인 것을 우선 선택.
  // - 수습→채용확정 자동 생성 시 원본 수습 계약이 is_voided_by_amend=true로 무효화되지 않은
  //   예외 상황(네트워크 오류 등)에서도 가장 최근 계약이 올바르게 선택되도록 방어한다.
  {
    const yr = parseInt(document.getElementById('pi-year')?.value) || 0;
    const mo = parseInt(document.getElementById('pi-month')?.value) || 0;
    let _piCandidates = [];
    // ── ① 명시적 계약 ID(지급대상 목록 행) → 해당 계약을 그대로 사용 (해지 계약 포함) ──
    if(contractId){
      const _byId = allContracts.find(c => c.id===contractId && c.employee_id===empId && !c.is_voided_by_amend && !c.is_draft);
      if(_byId) _piCandidates = [_byId];
    }
    // ── ② 명시 ID가 없으면 선택 년월을 실제로 커버하는 계약 우선 선택 ──
    // (과거 월 입력 시 미래 시작 계약이 로드되어 산정기간이 역전되는 버그 방지)
    if(_piCandidates.length === 0){
      // 지급대상 목록과 동일 상태 집합 (해지 계약 포함)
      const _VALID_ST = new Set([CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.PENDING, CONTRACT_STATUS.DOCS_INCOMPLETE,
        CONTRACT_STATUS.TERMINATE_PENDING, CONTRACT_STATUS.RENEWAL_PENDING, CONTRACT_STATUS.TERMINATED]);
      const _pool = allContracts.filter(c=>
        c.employee_id===empId && _VALID_ST.has(c.status) &&
        !c.is_voided_by_amend && !c.is_draft &&
        // 수습 기능 OFF → 수습 계약 제외
        (window._probationFeatureEnabled || !(typeof isProbationType === 'function' && isProbationType(c.contract_type)))
      );
      if(yr && mo){
        const _pStart = `${yr}-${String(mo).padStart(2,'0')}-01`;
        const _pEnd   = `${yr}-${String(mo).padStart(2,'0')}-${String(new Date(yr, mo, 0).getDate()).padStart(2,'0')}`;
        const _covering = _pool.filter(c=>{
          const cS = c.contract_start || '';
          const cE = (c.status===CONTRACT_STATUS.TERMINATED || c.status===CONTRACT_STATUS.TERMINATE_PENDING)
            ? (c.terminate_date || c.contract_end || '')
            : (c.contract_end || '');
          if(cS && cS > _pEnd) return false;   // 계약 시작이 월 말일 이후
          if(cE && cE < _pStart) return false; // 계약 종료가 월 1일 이전
          return true;
        });
        _piCandidates = _covering;
      }
      // ── ③ 커버 계약이 없으면 기존 동작: 유효(활성) 계약 중 최신 ──
      if(_piCandidates.length === 0){
        _piCandidates = _pool.filter(c=>
          c.status===EMP_STATUS.ACTIVE||c.status===CONTRACT_STATUS.ACTIVE||c.status===CONTRACT_STATUS.DOCS_INCOMPLETE||c.status===CONTRACT_STATUS.PENDING
        );
      }
    }
    if(_piCandidates.length > 1){
      // 복수 계약: contract_start 기준 내림차순 → 가장 최근 계약 선택
      _piCandidates.sort((a,b)=>(b.contract_start||'').localeCompare(a.contract_start||''));
    }
    piContract = _piCandidates[0] || null;
    // ── 무계약 전용 필드 복원 해제: 일반 계약 직원 UI로 전환 (2026-09-18) ──
    if(piContract && !piContract.is_virtual) _setupManualFields(false);
    // 근로계약서의 급여 산정기간 설정 (필수)
    if(piContract && !piContract.is_virtual){
      const _yrW = parseInt(document.getElementById('pi-year')?.value) || new Date().getFullYear();
      const _moW = parseInt(document.getElementById('pi-month')?.value) || (new Date().getMonth() + 1);
      // 주급 일용직: 실제 급여 반영 기간 = 해당 월의 주급 지급 주기 범위
      const _wkRange = (piContract.contract_type === 'daily' && piContract.pay_method === 'weekly')
        ? _piWeeklyRangeStr(piContract, _yrW, _moW) : null;
      if(_wkRange){
        const _wParts = _wkRange.split('~').map(s => s.replace(/\./g,'-'));
        const _pss = document.getElementById('pi-pay-period-start');
        const _pse = document.getElementById('pi-pay-period-end');
        if(_pss) _pss.value = _wParts[0];
        if(_pse) _pse.value = _wParts[1];
      } else {
      let _ctPpMo = piContract.pay_period_month;
      let _ctPpDay = parseInt(piContract.pay_period_day);
      // 일용직 월합산: 개별 산정기준일(pay_period_day_override)이 있으면 우선 사용
      if(piContract.contract_type === 'daily' && (piContract.pay_method === 'monthly' || !piContract.pay_method)){
        if(piContract.pay_period_day_override != null && piContract.pay_period_day_override !== ''){
          _ctPpDay = parseInt(piContract.pay_period_day_override);
        }
      }
      if(!_ctPpMo || !_ctPpDay){
        // 계약서에 산정기간이 없으면 고객사 설정으로 폴백 (차단하지 않음)
        const _coFbId = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
        const _coFb = (allCompanies||[]).find(c => c.id === _coFbId);
        _ctPpMo = _coFb?.pay_period_month || 'current_month';
        _ctPpDay = parseInt(_coFb?.pay_period_day) || 1;
        toast('근로계약서에 급여 산정기간이 없어 고객사 설정을 사용합니다.', 'warning');
      }
      const yr = parseInt(document.getElementById('pi-year')?.value) || new Date().getFullYear();
      const mo = parseInt(document.getElementById('pi-month')?.value) || (new Date().getMonth() + 1);
      const _isJeon = _ctPpMo === 'prev_month';
      const _sMo = _isJeon ? (mo === 1 ? 12 : mo - 1) : mo;
      const _sYr = (_isJeon && mo === 1) ? yr - 1 : yr;
      const _eDate = new Date(_sYr, _sMo - 1, _ctPpDay);
      _eDate.setMonth(_eDate.getMonth() + 1);
      _eDate.setDate(_eDate.getDate() - 1);
      document.getElementById('pi-pay-period-start').value = `${_sYr}-${String(_sMo).padStart(2,'0')}-${String(_ctPpDay).padStart(2,'0')}`;
      document.getElementById('pi-pay-period-end').value = fmtLocalDate(_eDate);
      }
    }
  }
  // 기준 모드 UI 전환 (고객사마다 다를 수 있으므로 직원 선택 시도 재확인)
  _switchInsuranceModeUI();
  // 계약 시작일 기준 고객사 스냅샷 취득 (계약 당시 allowance_config 사용)
  const _piLcCoId = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
  const _piLcContractTs = piContract?.contract_start ? new Date(piContract.contract_start).getTime() : null;
  const _piLcCo = (typeof getCompanySnapshotAt === 'function' && _piLcContractTs)
    ? (getCompanySnapshotAt(_piLcCoId, _piLcContractTs) || allCompanies.find(c=>c.id===_piLcCoId))
    : allCompanies.find(c=>c.id===_piLcCoId);
  const _piLcCfg = _piLcCo?.allowance_config || {};
  /** 계약서 pay_type → 없으면 회사 설정(계약 당시) fallback → 없으면 '' (통상임금 미포함) */
  const _ptOf = (contractPt, cfgKey) => contractPt || _piLcCfg[`${cfgKey}_pay_type`] || '';
  // 계약 시작일 기준 allowance_config 적용 (show/hide)
  applyPIAllowanceConfig(_piLcCfg || null);

  if(piContract){
    const isPI_Daily = piContract.contract_type ===CONTRACT_TYPE.DAILY;
    // 일용직: 기본급 자리에 일급여 채움
    setAmountVal('pi-base',          isPI_Daily ? (piContract.daily_wage||0) : piContract.base_salary);
    // 주휴수당은 출근일수 기반 자동계산 → 계약서 고정값 사용 안 함, 0으로 초기화 (calcPI에서 재계산, 일용직 포함)
    setAmountVal('pi-weekly-hol',    0);
    // ── 통상임금·고정수당: 일용직은 모두 0 처리 ──
    if(isPI_Daily){
      setAmountVal('pi-remote-area',   0);
      setAmountVal('pi-site',          0);
      setAmountVal('pi-position',      0);
      setAmountVal('pi-transport',     0); setPIPayType('transport', '');
      setAmountVal('pi-meal',          0); setPIPayType('meal', '');
      setAmountVal('pi-childcare',     0); setPIPayType('childcare', '');
      setAmountVal('pi-research',      0); setPIPayType('research', '');
      setPIPayType('communication',   '');
      setPIPayType('fitness',         '');
      setPIPayType('self_dev',        '');
      setPIPayType('book',            '');
      setPIPayType('overseas',        '');
      const depEl = document.getElementById('pi-dependents');
      if(depEl) depEl.value = 0;
    } else {
    setAmountVal('pi-remote-area',     piContract.remote_area_allowance||0);
    setAmountVal('pi-site',           piContract.site_allowance||0);
    setAmountVal('pi-position',      piContract.position_allowance);
    // 차량유지비: 항상 self_driving 고정
    { const ta = piContract.self_driving_allowance || piContract.transportation_allowance || piContract.car_maintenance || 0;
      // 계약서 pay_type → 없으면 allowance_config.car_pay_type fallback (다른 항목과 동일 패턴)
      const _ctRawPt = piContract.transportation_pay_type || piContract.self_driving_pay_type || piContract.transport_pay_type || '';
      const tp = _ptOf(_ctRawPt, 'car');
      setAmountVal('pi-transport', ta);
      setPIPayType('transport', tp);
    }
    setAmountVal('pi-meal',          piContract.meal_allowance);
    setPIPayType('meal',             _ptOf(piContract.meal_pay_type,          'meal'));
    setAmountVal('pi-childcare',     piContract.childcare_allowance||0);
    setPIPayType('childcare',        _ptOf(piContract.childcare_pay_type,     'childcare'));
    setAmountVal('pi-research',      piContract.research_allowance||0);
    setPIPayType('research',         _ptOf(piContract.research_pay_type,      'research'));
    setPIPayType('communication',    _ptOf(piContract.communication_pay_type, 'communication'));
    setPIPayType('fitness',          _ptOf(piContract.fitness_pay_type,       'fitness'));
    setPIPayType('self_dev',         _ptOf(piContract.self_dev_pay_type,      'self_dev'));
    setPIPayType('book',             _ptOf(piContract.book_pay_type,          'book'));
    setPIPayType('overseas',         _ptOf(piContract.overseas_pay_type,      'overseas'));
    // 부양가족 수: 직원 정보의 과세기준 부양가족 수 반영 (12/31 기준)
    (function(){
      const depEl = document.getElementById('pi-dependents');
      const depDisp = document.getElementById('pi-tax-dependents-disp');
      const emp = (allEmployees||[]).find(e => e.id === empId);
      const val = (emp && typeof emp.tax_dependents === 'number' && emp.tax_dependents >= 1) ? emp.tax_dependents : 1;
      if(depEl) depEl.value = val;
      if(depDisp) depDisp.textContent = val + '인';
    })();
    }
    calcAnnualLeaveTable();
    setAmountVal('pi-annual-pay',    0);
    // 급여 산정기간: 계약 만료 부분월이면 고객사 설정 시작일~만료일로 자동 계산,
    //   그 외에는 계약서에 입력된 값(pay_period) 그대로 표시
    { const _ppEl = document.getElementById('pi-pay-period');
      if(_ppEl){
        const _cType = piContract.contract_type || '';
        const _isPartialTarget =
          _cType ===CONTRACT_TYPE.REGULAR_PROBATION || _cType ===CONTRACT_TYPE.FIXED || _cType ===CONTRACT_TYPE.FIXED_PROBATION;

        // 만료일: salary_end_date 우선, 없으면 contract_end
        const _endRaw = piContract.salary_end_date || piContract.contract_end || '';

        // 급여 월
        const _ppYr = parseInt(document.getElementById('pi-year')?.value)  || 0;
        const _ppMo = parseInt(document.getElementById('pi-month')?.value) || 0;

        let _ppVal = piContract.pay_period || '';

        // 주급 일용직: 실제 급여 반영 기간(주급 지급 주기 범위)을 표시 — 월 고정(한달간) 대신 실제 주기
        if(piContract.contract_type === 'daily' && piContract.pay_method === 'weekly'){
          const _wkRng = _piWeeklyRangeStr(piContract, _ppYr, _ppMo);
          if(_wkRng) _ppVal = _wkRng;
        }

        // pay_period가 날짜범위 형식(YYYY.MM.DD~YYYY.MM.DD)이 아니면
        if(!_ppVal || !_ppVal.includes('.')){
          // ① 먼저 개별 계약의 pay_period_month/day 확인
          const _ctMo = piContract.pay_period_month;
          const _ctDay = parseInt(piContract.pay_period_day);
          if(_ctMo && _ctDay){
            const _isJeon = _ctMo === 'prev_month';
            const _sMo2 = _isJeon ? (_ppMo === 1 ? 12 : _ppMo - 1) : _ppMo;
            const _sYr2 = _isJeon && _ppMo === 1 ? _ppYr - 1 : _ppYr;
            const _eDate2 = new Date(_sYr2, _sMo2 - 1, _ctDay);
            _eDate2.setMonth(_eDate2.getMonth() + 1);
            _eDate2.setDate(_eDate2.getDate() - 1);
            _ppVal = `${_sYr2}.${String(_sMo2).padStart(2,'0')}.${String(_ctDay).padStart(2,'0')}~${_eDate2.getFullYear()}.${String(_eDate2.getMonth()+1).padStart(2,'0')}.${String(_eDate2.getDate()).padStart(2,'0')}`;
          } else {
            // ② 계약에도 없으면 고객사 설정으로 폴백
          const _coId2 = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
          const _co2   = allCompanies.find(c => c.id === _coId2);
          const _coMo2 = _co2?.pay_period_month || 'current_month';
          const _coDay2 = parseInt(_co2?.pay_period_day) || 1;
          if(_ppYr && _ppMo){
            const _isJeon = _coMo2 === 'prev_month';
            // 시작일: 전월이면 (급여월-1)의 지정일, 당월이면 급여월의 지정일
            const _sMo2 = _isJeon ? (_ppMo === 1 ? 12 : _ppMo - 1) : _ppMo;
            const _sYr2 = _isJeon && _ppMo === 1 ? _ppYr - 1 : _ppYr;
            // 종료일: 시작일 + 1개월 - 1일
            const _eDate2 = new Date(_sYr2, _sMo2 - 1, _coDay2);
            _eDate2.setMonth(_eDate2.getMonth() + 1);
            _eDate2.setDate(_eDate2.getDate() - 1);
            _ppVal = `${_sYr2}.${String(_sMo2).padStart(2,'0')}.${String(_coDay2).padStart(2,'0')}~${_eDate2.getFullYear()}.${String(_eDate2.getMonth()+1).padStart(2,'0')}.${String(_eDate2.getDate()).padStart(2,'0')}`;
          }
        }
      }

        if(_isPartialTarget && _endRaw && _ppYr && _ppMo){
          const _endDate   = new Date(_endRaw);

          // 고객사 pay_period_month / pay_period_day 컬럼으로 산정기간 말일 계산
          const _coId  = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
          const _co    = allCompanies.find(c => c.id === _coId);
          const _coMo  = _co?.pay_period_month || 'current_month';
          const _coDay = parseInt(_co?.pay_period_day) || 1;

          const _isJeonwol = _coMo
            ? (_coMo === 'prev_month')
            : (_co?.pay_period_month || 'current_month') === 'prev_month';

          // 산정기간 시작일 및 말일 계산
          let _periodStartStr, _periodEnd;
          if(_isJeonwol){
            const _prevMo = _ppMo === 1 ? 12 : _ppMo - 1;
            const _prevYr = _ppMo === 1 ? _ppYr - 1 : _ppYr;
            _periodStartStr = `${_prevYr}-${String(_prevMo).padStart(2,'0')}-${String(_coDay).padStart(2,'0')}`;
            _periodEnd = new Date(_prevYr, _prevMo - 1, _coDay);
          } else {
            _periodStartStr = `${_ppYr}-${String(_ppMo).padStart(2,'0')}-${String(_coDay).padStart(2,'0')}`;
            _periodEnd = new Date(_ppYr, _ppMo - 1, _coDay);
          }
          _periodEnd.setMonth(_periodEnd.getMonth() + 1);
          _periodEnd.setDate(_periodEnd.getDate() - 1);

          // 만료일이 산정기간 말일보다 이전 → 부분월(만근 미달)
          if(_endDate < _periodEnd){
            const _endMo  = String(_endDate.getMonth() + 1).padStart(2,'0');
            const _endDay = String(_endDate.getDate()).padStart(2,'0');
            const _endYr  = _endDate.getFullYear();
            const _sDate = new Date(_periodStartStr);
            const _sMo   = String(_sDate.getMonth() + 1).padStart(2,'0');
            const _sDay  = String(_sDate.getDate()).padStart(2,'0');
            const _sYr   = _sDate.getFullYear();

            _ppVal = `${_sYr}.${_sMo}.${_sDay}~${_endYr}.${_endMo}.${_endDay}`;
          }
        }

        // ── 계약 시작 부분월: 급여산정기간 시작일이 계약시작일 이후면 조정 ──
        // 단, 계약시작일이 산정기간 종료일보다 늦으면(해당 월에 계약이 아직 시작되지 않음)
        // 시작일을 치환하지 않음 → "2026.07.20~2026.05.31" 같은 역전 구간 방지
        {
          const _startRaw = piContract.salary_start_date || piContract.contract_start || '';
          if(_startRaw && _ppVal && _ppVal.includes('~')){
            const _startDate = new Date(_startRaw);
            const _parts = _ppVal.split('~');
            const _origStart = new Date(_parts[0].replace(/\./g,'-'));
            const _origEnd   = new Date(_parts[1].replace(/\./g,'-'));
            // 계약시작일이 산정기간 시작일보다 이후 → 산정기간 시작일을 계약시작일로 조정
            if(_startDate > _origStart && _startDate <= _origEnd){
              const _sYr3 = _startDate.getFullYear();
              const _sMo3 = String(_startDate.getMonth()+1).padStart(2,'0');
              const _sDay3 = String(_startDate.getDate()).padStart(2,'0');
              _ppVal = `${_sYr3}.${_sMo3}.${_sDay3}~${_parts[1]}`;
            }
          }
        }

        _ppEl.value = _ppVal;
        // ── 법정보호휴직 기간 제외 → 실효 산정기간 재계산 ──
        const _yr2 = parseInt(document.getElementById('pi-year')?.value);
        const _mo2 = parseInt(document.getElementById('pi-month')?.value);
        if (_yr2 && _mo2 && piContract) {
          const _detailedLeave = _getPIProtectedLeaveDetail(piContract.employee_id || '', _yr2, _mo2);
          if (_detailedLeave.hasLeave && _ppVal && _ppVal.includes('~')) {
            const _parts = _ppVal.split('~');
            const _ppStartRaw = _parts[0].replace(/\./g, '-');
            const _ppEndRaw   = _parts[1].replace(/\./g, '-');
            const _workingRanges = _calcWorkingPeriodsExcludingLeave(
              _ppStartRaw, _ppEndRaw, piContract.employee_id || '', _yr2, _mo2
            );
            if (_workingRanges.length > 0) {
              _ppEl.value = _workingRanges.join(', ');
            }
          }
        }
        // ── hidden 필드: 급여 산정기간 시작일/종료일 (연차·근태 계산용) ──
        if(_ppVal && _ppVal.includes('~')){
          const _parts2 = _ppVal.split('~');
          const _start = _parts2[0].replace(/\./g,'-');
          const _end   = _parts2[1].replace(/\./g,'-');
          const _ppStartEl = document.getElementById('pi-pay-period-start');
          const _ppEndEl   = document.getElementById('pi-pay-period-end');
          if(_ppStartEl) _ppStartEl.value = _start;
          if(_ppEndEl)   _ppEndEl.value   = _end;
        }
      }
    }
    // 통상시급: 계약서 hourly_wage → readonly 표시
    { const _hwDisp = document.getElementById('pi-hourly-wage-disp');
      if(_hwDisp){
        const _hw = parseFloat(piContract.hourly_wage) || 0;
        _hwDisp.textContent = _hw > 0 ? won(_hw) : '-';
      }
    }
    // 월 약정임금: 계약서 monthly_salary_agreed (수습은 수습 월 약정임금) → readonly 표시 (2026-09-17)
    {
      const _maDisp = document.getElementById('pi-monthly-agreed-disp');
      const _maRow  = document.getElementById('pi-row-monthly-agreed');
      if(_maRow) _maRow.style.display = isPI_Daily ? 'none' : '';
      if(_maDisp){
        if(isPI_Daily){ _maDisp.textContent = '-'; }
        else {
          const _ct2 = piContract.contract_type || '';
          const _isProb2 = _ct2 === CONTRACT_TYPE.REGULAR_PROBATION || _ct2 === CONTRACT_TYPE.FIXED_PROBATION;
          let _maVal = parseFloat(piContract.monthly_salary_agreed) || 0;
          if(_isProb2){
            const _pAmt = parseFloat(piContract.probation_amt) || 0;
            const _pPct = parseFloat(piContract.probation_pct) || 0;
            _maVal = _pAmt > 0 ? _pAmt : Math.round((parseFloat(piContract.monthly_salary_agreed)||0) * _pPct / 100);
          }
          if(_maVal <= 0) _maVal = Math.round((parseFloat(piContract.annual_salary)||0) / 12);
          _maDisp.textContent = _maVal > 0 ? won(_maVal) : '-';
        }
      }
    }
    // 고정 연장/야간/휴일근로수당: 근무시간표 기준 자동계산 → readonly 표시
    _updatePIFixedTopRows();
    // 정기 상여금: 계약서에 명시된 경우 자동 세팅 (없으면 0 초기화)
    setAmountVal('pi-bonus', parseFloat(piContract.regular_bonus||0)||0);
    setAmountVal('pi-performance',   0);
    setAmountVal('pi-communication',  0);
    // 기타수당 동적 항목 초기화 (이전 직원 잔류 방지)
    if(typeof _restorePIEtcAllowanceItems === 'function') _restorePIEtcAllowanceItems([]);
    document.getElementById('pi-ot-hours').value   = 0;
    document.getElementById('pi-night-hours').value = 0;
    document.getElementById('pi-hol-hours').value   = 0;
    // 근로 실적 자동산출 패널 초기화 및 계약 정보 표시
    (function(){
      const wp = document.getElementById('pi-work-auto-panel');
      const sw = document.getElementById('pi-ot-pay-simple-wrap');
      if(wp) wp.style.display = 'none';
      if(sw) sw.style.display = 'none';
    })();
    // 계약예정 상태 안내 배너 (계약 효력 개시 전인 경우만)
    const _piContractStatusBanner = piContract.status===CONTRACT_STATUS.PENDING
      ? `<div style="background:#fef9c3;border-radius:6px;padding:6px 10px;margin-bottom:8px;font-size:12px;color:#92400e;">
           ⚠️ <b>계약예정</b> 상태 — 계약 효력 개시 전입니다.</div>`
      : '';
    // ── 계약정보 카드 본문 빌드 ──────────────────────────────────────────────
    {
      const _ct       = piContract.contract_type || '';
      const _isProb   = _ct ===CONTRACT_TYPE.REGULAR_PROBATION || _ct ===CONTRACT_TYPE.FIXED_PROBATION;
      const _isFixed  = _ct ===CONTRACT_TYPE.FIXED     || _ct ===CONTRACT_TYPE.FIXED_PROBATION;
      const _isRegular = _ct ===CONTRACT_TYPE.REGULAR;

      // 계약기간 포맷 (계약직·계약직 수습·일용직)
      const _fmtDate = s => s ? s.replace(/-/g, '.') : '-';
      const _contractPeriod = `${_fmtDate(piContract.contract_start)} ~ ${_fmtDate(piContract.contract_end || '무기한')}`;

      // 수습기간: contract_start ~ _calcProbationEndDate 결과
      let _probPeriodStr = '';
      if(_isProb){
        const _probEnd = _calcProbationEndDate(piContract);
        _probPeriodStr = `${_fmtDate(piContract.contract_start)} ~ ${_fmtDate(_probEnd || piContract.contract_end)}`;
      }

      // 수습 월 약정임금: probation_amt(직접입력) 우선, 없으면 monthly_salary_agreed × probation_pct/100
      let _probMonthly = 0;
      if(_isProb){
        const _pAmt = parseFloat(piContract.probation_amt) || 0;
        const _pPct = parseFloat(piContract.probation_pct) || 0;
        const _mSal = parseFloat(piContract.monthly_salary_agreed) || 0;
        _probMonthly = _pAmt > 0 ? _pAmt : Math.round(_mSal * _pPct / 100);
      }

      // 유형별 임금 행
      let _salaryLine = '';
      if(isPI_Daily){
        _salaryLine = `<b>일급여:</b> ${won(piContract.daily_wage || piContract.base_salary)}<br>`;
      } else if(_isProb){
        _salaryLine = `<b>수습 월 약정임금:</b> ${won(_probMonthly)}<br>`;
      } else if(_isFixed){
        _salaryLine = `<b>월 약정임금:</b> ${won(piContract.monthly_salary_agreed)}<br>`;
      } else {
        // 정규직
        _salaryLine = `<b>연봉:</b> ${won(piContract.annual_salary)}<br>`;
      }

      // 일용직 지급방법 행 (일급/주급/월합산)
      let _payMethodLine = '';
      if(isPI_Daily){
        const _pm = piContract.pay_method || 'daily';
        const _pmLabel = {daily:'일급', weekly:'주급', monthly:'월합산'}[_pm] || '월합산';
        let _pmDesc = '';
        if(_pm === 'daily'){
          const _cond = piContract.pay_condition || 'same_day';
          const _n = parseInt(piContract.pay_after_days) || 0;
          _pmDesc = _cond === 'after_n_days' ? `근무일로부터 ${_n}일 후 지급` : '근무일 당일 지급';
        } else if(_pm === 'weekly'){
          const _WD = ['일','월','화','수','목','금','토'];
          const _wd = parseInt(piContract.pay_weekday);
          const _pws = piContract.pay_period_weekday != null ? parseInt(piContract.pay_period_weekday) : -1;
          _pmDesc = (_wd >= 0 && _wd <= 6)
            ? ((_pws >= 0 && _pws <= 6) ? `매주 ${_WD[_pws]}요일~${_WD[_wd]}요일 근무분 · 매주 ${_WD[_wd]}요일 지급` : `매주 ${_WD[_wd]}요일 지급`)
            : '지급 요일 미설정';
        } else {
          const _pd = parseInt(piContract.pay_period_day_override) || parseInt(piContract.pay_period_day) || 0;
          const _payD = typeof piContract.pay_day === 'number' ? piContract.pay_day : (parseInt(String(piContract.pay_day||'').slice(8,10))||0);
          _pmDesc = `산정기준일 ${_pd||'?'}일 · 매월 ${_payD||'?'}일 지급`;
        }
        _payMethodLine = `<b>지급방법:</b> <span style="color:#0891b2;font-weight:700;">${_pmLabel}</span> (${_pmDesc})<br>`;
      }

      // 계약기간 행 (계약직·계약직 수습·일용직)
      const _contractPeriodLine = (isPI_Daily || _isFixed)
        ? `<b>계약기간:</b> ${_contractPeriod}<br>`
        : '';

      // 수습기간 행
      const _probPeriodLine = _isProb
        ? `<b>수습기간:</b> ${_probPeriodStr}<br>`
        : '';

      // 입사일 행 (정규직 전용) — 직원 hire_date 우선 (재입사 시 갱신된 값이 이미 반영됨)
      let _hireDateLine = '';
      if(_isRegular){
        const _piEmpData = allEmployees.find(e => e.id === empId);
        const _hireDate  = _piEmpData?.hire_date || piContract.contract_start || '';
        _hireDateLine = `<b>입사일:</b> ${_fmtDate(_hireDate)}<br>`;
      }

      // 해지일 행 (해지·해지예정 계약): 입사일 다음행에 붉은색으로 표시
      let _terminateDateLine = '';
      if(piContract.status === CONTRACT_STATUS.TERMINATED || piContract.status === CONTRACT_STATUS.TERMINATE_PENDING){
        const _td = piContract.terminate_date || piContract.contract_end || '';
        if(_td){
          const _tdLabel = piContract.status === CONTRACT_STATUS.TERMINATE_PENDING ? '해지예정일' : '해지일';
          _terminateDateLine = `<b>${_tdLabel}:</b> <span style="color:#dc2626;font-weight:700;">${_fmtDate(_td)}</span><br>`;
        }
      }

      // 정기 지급항목 (근로계약에서 정한 항목 모두 표시 — 2026-09-18)
      const _allowItems = [
        ['정기 상여금', parseFloat(piContract.regular_bonus) || 0],
        ['현장수당',   parseFloat(piContract.site_allowance) || 0],
        ['직책수당',   parseFloat(piContract.position_allowance) || 0],
        ['기술수당',   parseFloat(piContract.skill_allowance) || 0],
        ['면허수당',   parseFloat(piContract.license_allowance) || 0],
        ['위험수당',   parseFloat(piContract.hazard_allowance) || 0],
        ['벽지수당',   parseFloat(piContract.remote_area_allowance) || 0],
        ['차량유지비', parseFloat(piContract.self_driving_allowance || piContract.transportation_allowance || piContract.car_maintenance) || 0],
        ['식대',       parseFloat(piContract.meal_allowance) || 0],
        ['보육수당',   parseFloat(piContract.childcare_allowance) || 0],
        ['연구활동비', parseFloat(piContract.research_allowance) || 0],
      ].filter(([, amt]) => amt > 0);
      const _allowLines = _allowItems
        .map(([label, amt]) => `<b>${label}:</b> ${won(amt)}`)
        .join('<br>');
      const _bottomLine = isPI_Daily
        ? `<b>기본근로:</b> 일${piContract.work_hours_per_day}h`
        : `<b>기본근로:</b> 일${piContract.work_hours_per_day}h · 주${piContract.work_days_per_week}일`;

      document.getElementById('pi-contract-info').innerHTML =
        _piContractStatusBanner +
        _contractPeriodLine +
        _probPeriodLine +
        _hireDateLine +
        _terminateDateLine +
        _salaryLine +
        _payMethodLine +
        `<b>통상시급:</b> ${won(piContract.hourly_wage)}/h<br>` +
        _bottomLine + '<br>' +
        `<div id="pi-contract-fixed-info"></div>` + // 고정 연장/야간/휴일 근로 (기본근로 바로 아래, calcPI에서 갱신)
        _allowLines;
    }
    card.style.display='block';
    // 계약서 고정 항목 잠금
    _setPIContractReadonly(true);
    // 계약서 금액 0인 fixed 항목 숨김 (childcare 제외)
    _hideZeroContractPIRows();
  } else {
    document.getElementById('pi-contract-info').innerHTML='⚠️ 유효한 계약서가 없습니다.';
    card.style.display='block';
    // 계약 없으면 산정기간·통상시급·월 약정임금·연차자동계산 초기화
    const _ppEl2 = document.getElementById('pi-pay-period'); if(_ppEl2) _ppEl2.value = '';
    const _hwDisp2 = document.getElementById('pi-hourly-wage-disp'); if(_hwDisp2) _hwDisp2.textContent = '-';
    { const _maDisp2 = document.getElementById('pi-monthly-agreed-disp'); if(_maDisp2) _maDisp2.textContent = '-'; }
    { const _maRow2 = document.getElementById('pi-row-monthly-agreed'); if(_maRow2) _maRow2.style.display = ''; }
    // 계약 없으면 고정수당 행 숨김
    { const _r1=document.getElementById('pi-row-fixed-ot-disp');    if(_r1) _r1.style.display='none'; }
    { const _r2=document.getElementById('pi-row-fixed-night-disp'); if(_r2) _r2.style.display='none'; }
    { const _r3=document.getElementById('pi-row-fixed-hol-disp');   if(_r3) _r3.style.display='none'; }
    { const _chk2=document.getElementById('pi-annual-auto-chk'); if(_chk2) _chk2.checked=false;
      const _ap2=document.getElementById('pi-annual-pay');
      if(_ap2){ _ap2.readOnly=false; _ap2.classList.remove('pi-input-readonly'); } }
    // 계약 없으면 잠금 해제
    _setPIContractReadonly(false);
  }
  // ── 수습 만료일 초과 검사 (직원/계약 변경 시 즉시 갱신) ──
  const _probOverrunOnLoad = _checkPIProbationOverrun();
  if(_probOverrunOnLoad) _setPIInputLocked(true);

  // ── 근로일수 · 총 근로시간 자동 입력 (직원 선택 시 항상 새로 계산) ──
  // 직원을 바꿔도 이전 값이 남지 않도록 필드를 먼저 초기화한 후 강제 적용
  {
    const _wdEl = document.getElementById('pi-work-days');
    const _thEl = document.getElementById('pi-total-hours');
    // max 속성: piContract 유무와 무관하게 항상 당월 달력 일수로 갱신
    {
      const _yr0 = parseInt(document.getElementById('pi-year')?.value)  || 0;
      const _mo0 = parseInt(document.getElementById('pi-month')?.value) || 0;
      if(_wdEl && _yr0 && _mo0) _wdEl.max = new Date(_yr0, _mo0, 0).getDate();
    }
    if(_wdEl) _wdEl.value = '';
    if(_thEl) _thEl.value = '';
  }
  // setPIPayType 호출이 모두 끝났으므로 비정기 섹션 이동 처리 후 calcPI 1회 실행
  _renderPIIrregularRows();
  _piContractLoading = false;
  calcPI();

  // ── 근로일수 · 총 근로시간 자동 입력 (직원 선택 시 항상 새로 계산) ──
  _applyPIDefaultWorkDays(true);
  _piDailyWorkLogApply(); // 상용직 아님 일용직: 일별 공수 그리드 (2026-09-03)
  _applyPIOvertimeAutoFill(); // 추가근무 실적 → 연장/야간/휴일 자동 입력 (2026-09-17)

  // ── 지급일 자동 입력 + readonly 제어 ──
  _applyPIPayDate(true);

  // ── 임시저장 배너 체크 (직원 선택 시) ──
  {
    const _empIdForDraft = document.getElementById('pi-employee')?.value;
    const _yrForDraft    = parseInt(document.getElementById('pi-year')?.value);
    const _moForDraft    = parseInt(document.getElementById('pi-month')?.value);
    piDraftId = null; // 직원 바뀌면 초기화
    if(_empIdForDraft && _yrForDraft && _moForDraft){
      _checkAndShowPIDraftBanner(_empIdForDraft, _yrForDraft, _moForDraft);
    } else {
      const draftBanner = document.getElementById('pi-draft-banner');
      if(draftBanner) draftBanner.style.display = 'none';
    }
  }

  // ── 직전월 메모 인계 (직원 선택 시) ──
  _loadPrevMonthMemos();

  // ── 계약서 기본급 ↔ 기존 급여 기본급 불일치 경고 ──
  _piCheckWageGapBanner();
}

// ══════════════════════════════════════════════════════════════════
// 계약서 ↔ 급여 기본급 불일치 점검 (2026-11-14)
//   · 계약 개정·임금 인상 후 급여가 갱신되지 않은 케이스를 저장 전에 경고
//   · 일할 계산된 월(근로일수 < 소정근로일수)은 정상 범위이므로 제외
// ══════════════════════════════════════════════════════════════════
/** 계약서 기준 월 기본급(수습 반영, 만근 기준) */
function _piContractFullBase(){
  if(!piContract || piContract.is_virtual) return 0;
  if(piContract.contract_type === CONTRACT_TYPE.DAILY) return parseFloat(piContract.daily_wage) || 0;
  let base = parseFloat(piContract.base_salary) || 0;
  if(typeof _piProbRatio === 'function'){
    const r = _piProbRatio();
    if(r > 0 && r < 1) base = Math.round(base * r);
  }
  return base;
}

/** 계약서 기준 월 소정근로일수 (미저장 계약은 주 근로일수로 산정) */
function _piContractMonthDays(){
  if(!piContract) return 0;
  const saved = parseFloat(piContract.work_days_per_month) || 0;
  if(saved > 0) return saved;
  const dpw = parseFloat(piContract.work_days_per_week) || 5;
  return Math.round(dpw * 4.345);
}

/** 급여 1건과 계약 기준 기본급의 차이 (만근 월만) */
function _piWageGapOf(payroll){
  if(!payroll || !piContract || piContract.is_virtual) return null;
  if(piContract.contract_type === CONTRACT_TYPE.DAILY) return null;
  const contractBase = _piContractFullBase();
  if(!contractBase) return null;
  const storedBase = parseFloat(payroll.base_salary) || 0;
  const workDays = parseFloat(payroll.work_days) || 0;
  const contractDays = _piContractMonthDays();
  if(contractDays && workDays && workDays < contractDays) return null;
  const diff = storedBase - contractBase;
  if(Math.abs(diff) <= 1) return null;
  return { contractBase, storedBase, diff, workDays, contractDays };
}

/** 선택된 직원·년월의 기존 급여와 계약 기본급을 비교해 배너 표시 */
function _piCheckWageGapBanner(){
  const banner = document.getElementById('pi-wage-gap-banner');
  if(!banner) return;
  const empId = document.getElementById('pi-employee')?.value;
  const yr = parseInt(document.getElementById('pi-year')?.value);
  const mo = parseInt(document.getElementById('pi-month')?.value);
  if(!empId || !yr || !mo || !piContract){ banner.style.display = 'none'; window._piWageGap = null; return; }
  // 수정 중인 급여가 있으면 그것을, 없으면 해당 월 최신 급여를 기준으로 비교 (중복 레코드 대비)
  const _monthPays = (allPayrolls || []).filter(p => p.employee_id === empId && Number(p.pay_year) === yr && Number(p.pay_month) === mo && !p.is_draft);
  const payroll = (typeof piEditPayrollId !== 'undefined' && piEditPayrollId && _monthPays.find(p => p.id === piEditPayrollId))
    || _monthPays.slice().sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
  const gap = _piWageGapOf(payroll);
  window._piWageGap = gap;
  if(!gap){ banner.style.display = 'none'; return; }
  const textEl = document.getElementById('pi-wage-gap-text');
  if(textEl){
    const sign = gap.diff > 0 ? '+' : '-';
    textEl.innerHTML =
      `<b>${yr}년 ${mo}월</b> 급여의 기본급이 계약서와 다릅니다. ` +
      `계약서 <b>${won(gap.contractBase)}</b> · 저장된 급여 <b>${won(gap.storedBase)}</b> ` +
      `(차액 ${sign}${won(Math.abs(gap.diff))})<br>` +
      `계약 개정·임금 인상 후 급여가 갱신되지 않았을 수 있습니다. 아래 버튼으로 계약서 금액을 적용하거나, 급여를 다시 저장하면 계약 기준으로 재계산됩니다.`;
  }
  banner.style.display = '';
}

function hidePIWageGapBanner(){
  const banner = document.getElementById('pi-wage-gap-banner');
  if(banner) banner.style.display = 'none';
}

/** 배너에서 '계약서 금액 적용' — 기본급을 계약 금액으로 맞추고 재계산 */
function _piApplyContractBase(){
  const base = _piContractFullBase();
  if(!base){ toast('적용할 계약 금액이 없습니다.', 'error'); return; }
  setAmountVal('pi-base', base);
  calcPI();
  hidePIWageGapBanner();
  toast(`계약서 기본급 ${won(base)}을 적용했습니다. 저장하면 반영됩니다.`);
}

/** 저장 직전 확인 — 계약서 기본급과 입력 기본급이 다르면 사용자 확인 */
async function _piConfirmWageGapBeforeSave(){
  if(!piContract || piContract.is_virtual) return true;
  if(piContract.contract_type === CONTRACT_TYPE.DAILY) return true;
  const contractBase = _piContractFullBase();
  if(!contractBase) return true;
  const workDays = parseFloat(document.getElementById('pi-work-days')?.value) || 0;
  const contractDays = _piContractMonthDays();
  if(contractDays && workDays && workDays < contractDays) return true; // 일할 계산 월
  const formBase = gv('pi-base');
  const diff = formBase - contractBase;
  if(Math.abs(diff) <= 1) return true;
  const sign = diff > 0 ? '+' : '-';
  return confirm(
    `계약서 기본급(${won(contractBase)})과 이번 달 기본급(${won(formBase)})이 다릅니다.\n` +
    `차액: ${sign}${won(Math.abs(diff))}\n\n그래도 저장하시겠습니까?`
  );
}

// ── 직전월 급여 메모 인계 ──────────────────────────────────────────────────────
// 건강보험연말정산·장기요양보험연말정산·소득세연말정산·기타 4개 메모를
// 직전 달 확정 급여(is_draft=false)에서 읽어와 현재 입력폼에 채운다.
// 이미 수정 모드(piEditPayrollId)이거나 임시저장 복원 직후에는 실행하지 않는다.
function _loadPrevMonthMemos(){
  // 수정 모드 또는 임시저장 복원 상태에서는 덮어쓰지 않음
  if(piEditPayrollId) return;

  const empId = document.getElementById('pi-employee')?.value;
  const yr    = parseInt(document.getElementById('pi-year')?.value)  || 0;
  const mo    = parseInt(document.getElementById('pi-month')?.value) || 0;
  if(!empId || !yr || !mo) { _hidePrevMemoBanner(); return; }

  // 직전월 계산 (1월→전년 12월)
  const prevYr = mo === 1 ? yr - 1 : yr;
  const prevMo = mo === 1 ? 12     : mo - 1;

  // 직전월 확정 급여 레코드 검색 (is_draft=false 또는 없는 레코드)
  const prevPay = (allPayrolls || []).find(p =>
    p.employee_id === empId &&
    p.pay_year    === prevYr &&
    p.pay_month   === prevMo &&
    !p.is_draft
  );

  // 인계할 메모 4개 추출
  const memos = {
    'pi-health-adj-yearend-memo': (prevPay?.health_insurance_adjust_yearend_memo || '').trim(),
    'pi-ltcare-adj-yearend-memo': (prevPay?.ltcare_adjust_yearend_memo           || '').trim(),
    'pi-yearend-memo':            (prevPay?.year_end_tax_adjust_memo              || '').trim(),
    'pi-advance-memo':            (prevPay?.advance_deduction_memo                || '').trim(),
  };

  const hasAny = Object.values(memos).some(v => v !== '');
  if(!hasAny){ _hidePrevMemoBanner(); return; }

  // 각 textarea에 값 설정 (현재 폼이 비어있을 때만 채움 — 사용자가 이미 입력한 내용 보호)
  let filled = 0;
  for(const [id, val] of Object.entries(memos)){
    const el = document.getElementById(id);
    if(el && val){
      // 현재 textarea가 비어있을 때만 인계 (수동 입력 보호)
      if((el.value || '').trim() === ''){
        el.value = val;
        filled++;
      }
    }
  }

  if(filled > 0){
    // 배너 표시
    const banner = document.getElementById('pi-prev-memo-banner');
    const title  = document.getElementById('pi-prev-memo-banner-title');
    if(banner){
      if(title) title.textContent = `직전월(${prevYr}년 ${prevMo}월) 메모 인계`;
      banner.style.display = 'block';
    }
  } else {
    _hidePrevMemoBanner();
  }
}

function _hidePrevMemoBanner(){
  const banner = document.getElementById('pi-prev-memo-banner');
  if(banner) banner.style.display = 'none';
}

function _dismissPrevMemoBanner(){
  _hidePrevMemoBanner();
}
const gv=id=>{const el=document.getElementById(id);return el?parseFloat((el.value||'').replace(/,/g,''))||0:0;};

/**
 * 근로일수·총근로시간 단위를 값에 직접 붙여 표시 (기본급 "2,182,680원"처럼 숫자·단위 간격 없음 — 2026-09-17)
 * - setter: 숫자(문자열)가 쓰이면 실제 input 값은 "값+단위"로 렌더링
 * - getter: 단위를 떼고 숫자 문자열만 반환 → 기존 parseFloat/gv 로직 그대로 동작
 */
function _piUnitInputInit(){
  // 단위를 필드 내부(숫자 다음)에 표기 — 근로일수 '일', 총근로시간 'h', 부양가족·자녀 수 '인' (2026-09-18)
  [['pi-work-days','일'],['pi-total-hours','h'],['pi-tax-dependents-input','인'],['pi-dependents','인']].forEach(([id,unit]) => {
    const el = document.getElementById(id);
    if(!el || el.__piUnitHooked) return;
    el.__piUnitHooked = true;
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(el, 'value', {
      get(){
        const raw = d.get.call(this);
        if(raw === '' || raw == null) return '';
        const s = String(raw);
        return s.endsWith(unit) ? s.slice(0, -unit.length) : s;
      },
      set(v){
        if(v === '' || v == null){ d.set.call(this, ''); return; }
        d.set.call(this, String(v) + unit);
      }
    });
    // 초기값(HTML 기본값)에 단위가 없으면 붙임
    const _raw = d.get.call(el);
    if(_raw !== '' && _raw != null && !String(_raw).endsWith(unit)) d.set.call(el, String(_raw) + unit);
  });
}
// ── 현재 선택된 고객사의 4대보험 적용 기준 반환 ──
function _getPIInsuranceBasis(){
  // currentGlobalCompanyId 우선, 없으면 숨김 select value 폴백
  const coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
  const co = allCompanies.find(c=>c.id===coId);
  return co?.insurance_basis || 'rate_based';
}

// ── 고객사 allowance_config 파싱 (문자열 JSON 또는 객체) ──
function _getPITaxCfg(){
  const co = allCompanies.find(c => c.id === currentGlobalCompanyId);
  if(!co?.allowance_config) return {};
  const cfg = co.allowance_config;
  return typeof cfg === 'string' ? (() => { try { return JSON.parse(cfg); } catch(e){ return {}; } })() : cfg;
}

// ── 비과세 항목 한도 힌트 (소득세법 제12조 — 월 20만원 한도) ──
// 비과세 설정(car/meal/research/childcare)된 정기지급 항목 행 아래에 힌트를 렌더링한다.
// daily(출근일수에 따름) 항목은 '출근일수에 따름' 뱃지 옆(라벨 내부 인라인)에 함께 표시 (2026-09-19)
function _updatePITaxExemptHints(){
  const _cfg = _getPITaxCfg();
  const _rows = [
    { key:'car',         rowId:'pi-transport-row',  ptField:'transport' },
    { key:'meal',        rowId:'pi-row-meal',       ptField:'meal' },
    { key:'research',    rowId:'pi-row-research',   ptField:'research' },
    { key:'childcare',   rowId:'pi-row-childcare',  ptField:'childcare' },
    { key:'remote_area', rowId:'pi-row-remote-area' },
  ];
  _rows.forEach(({ key, rowId, ptField }) => {
    const row = document.getElementById(rowId);
    if(!row) return;
    // 기존 힌트(라벨 내부·행 아래 모두) 제거 후 재생성 (2026-09-19)
    const oldHint = document.getElementById(`pi-te-hint-${key}`);
    if(oldHint) oldHint.remove();
    const isVisible = row.style.display !== 'none' && row.offsetParent !== null;
    // 표준 비과세 항목(보육·차량·식대·연구·벽지)은 전 고용형태 공통으로 기본 비과세
    // → config에 flag가 없어도(false 명시가 아닌 이상) 비과세로 간주 (2026-09-18)
    const isExempt = _cfg[`${key}_tax_exempt`] !== false;
    if(!(isVisible && isExempt)) return;
    // 보육수당은 자녀 1인당 월 20만원, 그 외 항목은 월 20만원 한도 (2026-09-18)
    const text = (key === 'childcare') ? '비과세 · 자녀 1인당 월 20만원 한도' : '비과세 · 월 20만원 한도';
    const isDaily = ptField ? (_piPayTypes[ptField] === 'daily') : false;
    if(isDaily){
      // 출근일수에 따름: 힌트를 뱃지 옆(라벨 내부 인라인)에 함께 표시 — 행 이동 시 함께 따라감 (2026-09-19)
      const label = row.querySelector('label');
      if(!label) return;
      const hint = document.createElement('span');
      hint.id = `pi-te-hint-${key}`;
      hint.style.cssText = 'font-size:10.5px;color:#6b7280;font-weight:400;margin-left:4px;white-space:nowrap;';
      hint.textContent = `(${text})`;
      label.appendChild(hint);
    } else {
      const hint = document.createElement('div');
      hint.id = `pi-te-hint-${key}`;
      hint.className = 'pi-total-hint'; // 일반 힌트와 동일 스타일
      row.insertAdjacentElement('afterend', hint); // 레이블 아래 행
      hint.textContent = text;
    }
  });
}

// ── 특정 년월의 4대보험 산정기준 등록 여부 확인 ──
// 반환: { ok: true } | { ok: false, missing: ['국민연금', ...] }
// companyId: 선택적 인자 - 전달 시 해당 고객사 insurance_basis를 직접 조회 (글로벌 상태 기준 오제)
function _checkPIStandardsReady(yr, mo, companyId){
  // 확정액 기준 고객사는 요율 불필요 → 항상 통과
  const _basisCoId = companyId || currentGlobalCompanyId || document.getElementById('pi-company')?.value;
  const _basisCo = allCompanies.find(c=>c.id===_basisCoId);
  if((_basisCo?.insurance_basis || 'rate_based') === 'fixed_amount') return { ok: true };

  const payDate = `${yr}-${String(mo).padStart(2,'0')}-01`;
  const types = [
    { key:'national_pension', label:'국민연금' },
    { key:'health',           label:'건강보험' },
    { key:'long_term_care',   label:'장기요양보험' },
    { key:'employment',       label:'고용보험' },
  ];
  const missing = types
    .filter(t => {
      // ① 적용기간 내 매칭
      const exact = _allInsuranceRates.find(r =>
        r.insurance_type === t.key &&
        payDate >= (r.period_start||'') &&
        payDate <= (r.period_end||'9999-12-31')
      );
      if(exact) return false; // 있음 → 누락 아님
      // ② 매칭 실패 시: 해당 유형의 데이터가 하나라도 있으면 누락 아님 (최신 요율 지속 적용)
      const any = _allInsuranceRates.some(r => r.insurance_type === t.key);
      return !any;
    })
    .map(t => t.label);

  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

// ──────────────────────────────────────────────────────────────────────────────
// _calcPIDefaultWorkDays(contract, year, month)
//   근로계약서 기준으로 해당 연월의 기본 근로일수·총 근로시간을 자동 계산한다.
//
//   ■ 정규직 / 정규직 수습
//     → 해당 월 만근 기준 (주 소정근로일 × 해당 월 평일 카운팅)
//     → work_days_per_month 계약 필드가 있으면 그 값 사용 (가장 우선)
//
//   ■ 계약직 / 계약직 수습
//     → 급여산정기간(salary_start_date ~ salary_end_date) 우선,
//        없으면 계약 기간(contract_start ~ contract_end) 사용
//     → 급여산정 종료일이 해당 월 안에 있으면 잔여 평일만 계산 (partial_end)
//     → 급여산정 시작일이 해당 월 안에 있으면 입사 후 평일만 계산 (partial_start)
//     → 양쪽 다 해당 월 안이면 교집합 범위만 계산 (partial_both)
//
//   반환: { workDays: number, totalHours: number, mode: 'full'|'partial_end'|'partial_start'|'partial_both'|'none', description: string }
//   - workDays  : 정수 (평일 기준)
//   - totalHours: workDays × work_hours_per_day
// ──────────────────────────────────────────────────────────────────────────────
function _calcPIDefaultWorkDays(contract, year, month){
  if(!contract || !year || !month){
    return { workDays: 0, totalHours: 0, mode: 'none', description: '' };
  }

  const hpd = parseFloat(contract.work_hours_per_day) || 8;  // 일 소정근로시간
  const dpw = parseFloat(contract.work_days_per_week)  || 5;  // 주 소정근로일수
  const cType = contract.contract_type || '';
  const isFixed = cType === CONTRACT_TYPE.FIXED || cType === CONTRACT_TYPE.FIXED_PROBATION;

  // ── 급여산정기간 시작·종료일 (회사 pay_period_month/day 기준) ──────────
  const _coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
  const _co   = allCompanies.find(c => c.id === _coId);
  const _ppMo = _co?.pay_period_month || 'current_month';
  const _ppDay = parseInt(_co?.pay_period_day) || 1;
  let ppStart, ppEnd; // 회사 급여산정기간
  if(_ppMo === 'prev_month'){
    // 전월 D일 ~ 당월 (D-1)일
    ppStart = new Date(year, month - 2, _ppDay);
    ppEnd   = new Date(year, month - 1, _ppDay);
    ppEnd.setDate(ppEnd.getDate() - 1);
  } else {
    // 당월 D일 ~ 익월 (D-1)일
    ppStart = new Date(year, month - 1, _ppDay);
    ppEnd   = new Date(year, month, _ppDay);
    ppEnd.setDate(ppEnd.getDate() - 1);
  }

  // ── 계약직: 급여산정기간 우선 / fallback 계약기간 ────────────────────────
  let periodStartDate = null, periodEndDate = null;
  if(isFixed){
    const ssRaw = contract.salary_start_date || contract.contract_start;
    const seRaw = contract.salary_end_date   || contract.contract_end;
    periodStartDate = ssRaw ? new Date(ssRaw) : null;
    periodEndDate   = seRaw ? new Date(seRaw) : null;
  }

  // 정규직: contract_start만 참조 (입사 첫달 partial_start 처리용)
  const csDate = contract.contract_start ? new Date(contract.contract_start) : null;

  // ── 실제 근무 범위 결정 (계약 기간 ∩ 급여산정기간) ──────────────────
  let rangeStart = ppStart;
  let rangeEnd   = ppEnd;
  if(isFixed){
    if(periodStartDate && periodStartDate > rangeStart) rangeStart = periodStartDate;
    if(periodEndDate   && periodEndDate   < rangeEnd)   rangeEnd   = periodEndDate;
  } else {
    if(csDate && csDate > rangeStart) rangeStart = csDate;
    // 급여산정기간 종료일과 계약 종료일(있으면) 중 빠른 쪽
    if(contract.contract_end){
      const _ceDate = new Date(contract.contract_end);
      if(_ceDate < rangeEnd) rangeEnd = _ceDate;
    }
  }

  if(rangeStart > rangeEnd){
    return { workDays: 0, totalHours: 0, mode: 'none', description: '해당 월 근무 없음' };
  }

  // ── 만근 기준 소정근로일수 (급여산정기간 전체 기준) ─────────────────
  const fullMonthWorkDays = _countWorkDays(ppStart, ppEnd, dpw);

  // ── 실제 근무일수 카운팅 ────────────────────────────────────────────
  const isFullPeriod = (rangeStart.getTime() === ppStart.getTime() &&
                        rangeEnd.getTime()   === ppEnd.getTime());
  let actualWorkDays;
  if(isFullPeriod){
    actualWorkDays = fullMonthWorkDays;
  } else {
    actualWorkDays = _countWorkDays(rangeStart, rangeEnd, dpw);
  }
  actualWorkDays = Math.round(actualWorkDays);

  // ── 모드·설명 ───────────────────────────────────────────────────────
  let mode, description;
  const _ppLabel = `${fmtLocalDate(ppStart)}~${fmtLocalDate(ppEnd)}`;
  if(isFixed){
    const pStartInPeriod = periodStartDate && periodStartDate >= ppStart && periodStartDate <= ppEnd;
    const pEndInPeriod   = periodEndDate   && periodEndDate   >= ppStart && periodEndDate   <= ppEnd;
    const ssLabel = contract.salary_start_date || contract.contract_start || '';
    const seLabel = contract.salary_end_date   || contract.contract_end   || '';
    if(pStartInPeriod && pEndInPeriod){
      mode = 'partial_both';
      description = `급여산정기간(${_ppLabel}) × 계약기간(${ssLabel}~${seLabel})`;
    } else if(pEndInPeriod){
      mode = 'partial_end';
      description = `급여산정 종료일 ${seLabel} 기준 잔여 근무`;
    } else if(pStartInPeriod){
      mode = 'partial_start';
      description = `급여산정 시작일 ${ssLabel} 이후 근무`;
    } else {
      mode = 'full';
      description = `만근 기준 (급여산정기간 ${_ppLabel})`;
    }
  } else {
    const csInPeriod = csDate && csDate >= ppStart && csDate <= ppEnd;
    const ceInPeriod = contract.contract_end && new Date(contract.contract_end) >= ppStart && new Date(contract.contract_end) <= ppEnd;
    if(csInPeriod || (actualWorkDays < fullMonthWorkDays)){
      const reason = csInPeriod ? `입사일 ${contract.contract_start} 이후` : '계약 종료일 기준';
      mode = 'partial_start';
      description = `${reason} 근무 (급여산정기간 ${_ppLabel})`;
    } else {
      mode = 'full';
      description = `만근 기준 (급여산정기간 ${_ppLabel})`;
    }
  }

  const totalHours = actualWorkDays * hpd;
  return { workDays: actualWorkDays, totalHours, mode, description };
}

// ──────────────────────────────────────────────────────────────────────────────
// _countWorkDays(startDate, endDate, daysPerWeek)
//   startDate ~ endDate (포함) 사이의 소정근로일수를 카운팅.
//   daysPerWeek: 5 → 월~금 / 6 → 월~토 / 그 외 → 월~금 기본
// ──────────────────────────────────────────────────────────────────────────────
function _countWorkDays(startDate, endDate, daysPerWeek){
  const dpw = daysPerWeek || 5;
  // 주 마지막 휴일 요일 집합: 0=일, 6=토
  const offDays = dpw >= 6 ? new Set([0]) : new Set([0, 6]); // 5일제: 토·일 쉬고, 6일제: 일만 쉬고
  let count = 0;
  const cur = new Date(startDate);
  while(cur <= endDate){
    if(!offDays.has(cur.getDay())) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

/** 일할계산 방식 힌트 (고객사 proration_method 기준 — 근로일수 아래 표시) */
function _updatePIProrationHint(){
  const el = document.getElementById('pi-proration-hint');
  if(!el) return;
  if(!piContract){ el.style.display = 'none'; return; }
  const _coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value || '';
  const _co = (allCompanies||[]).find(c => c.id === _coId);
  const _pm = _co?.proration_method || '30day_fixed';
  if(_pm === '30day_fixed'){
    el.textContent = '일할계산 · 30일 고정 기준';
  } else {
    const yr = parseInt(document.getElementById('pi-year')?.value)  || 0;
    const mo = parseInt(document.getElementById('pi-month')?.value) || 0;
    const _res = _calcPIDefaultWorkDays(piContract, yr, mo);
    const _wd = (_res && _res.workDays > 0) ? _res.workDays : 0;
    el.textContent = '일할계산 · 월 소정근로일수 기준' + (_wd > 0 ? ` (만근 ${_wd}일)` : '');
  }
  el.style.display = '';
}

// ──────────────────────────────────────────────────────────────────────────────
// _applyPIDefaultWorkDays(forceOverwrite)
//   현재 선택된 계약·연·월 기준으로 근로일수·총 근로시간을 자동 입력한다.
// ── 가상 직원(대표자/등기임원/특수관계인) 수동 입력 필드 전환 ──
// ── 가상 직원(대표자/등기임원/특수관계인) ID → 가상 emp 객체 조회 (2026-09-18) ──
// allEmployees에 없는 무계약 인원을 id로 찾는다 (rep_{coId}_{idx} / 등기임원 id / 특수관계인 id)
function _piVirtualEmpById(empId){
  if(!empId) return null;
  if(empId.startsWith('rep_')){
    const rest = empId.slice(4);
    const lastU = rest.lastIndexOf('_');
    const idx = parseInt(rest.slice(lastU + 1));
    const coId2 = rest.slice(0, lastU);
    const co2 = (allCompanies||[]).find(c => c.id === coId2);
    if(co2){
      let reps = [];
      try { reps = typeof co2.representatives === 'string' ? JSON.parse(co2.representatives) : (co2.representatives || []); } catch(e){ reps = []; }
      const rep = reps[idx];
      if(rep && rep.name) return { id: empId, name: rep.name, company_id: coId2, employment_category: CONTRACT_TYPE.REPRESENTATIVE };
    }
    return null;
  }
  const exec = (allExecutives||[]).find(e => e.id === empId);
  if(exec) return { id: exec.id, name: exec.name, company_id: exec.company_id, employment_category: CONTRACT_TYPE.EXECUTIVE, position: exec.position };
  const rel = (allRelatedParties||[]).find(r => r.id === empId);
  if(rel) return { id: rel.id, name: rel.name, company_id: rel.company_id, employment_category: CONTRACT_TYPE.RELATED_PARTY, position: rel.relationship };
  return null;
}

// ──────────────────────────────────────────────────────────────────────────────
// 무계약 인원(대표자/등기임원/특수관계인) 전용 폼 전환 (2026-09-18)
//   show=true : 산정기간·월약정임금·부양가족 직접 입력 표시,
//               근태·근로실적·연차·고용보험 관련 항목 전부 숨김
//   show=false: 계약 직원 기본 UI 복원
// ──────────────────────────────────────────────────────────────────────────────
function _setupManualFields(show){
  // 계약정보 카드 버튼: 무계약 시 비활성, 계약 직원 복귀 시 재활성 (2026-09-18)
  if(!show){
    const _ciBtn2 = document.getElementById('pi-contract-card')?.querySelector('button');
    if(_ciBtn2) _ciBtn2.disabled = false;
  }
  // 급여 산정기간
  const _ppDisp = document.getElementById('pi-row-pay-period-disp');
  const _ppInput = document.getElementById('pi-row-pay-period-input');
  if(_ppDisp) _ppDisp.style.display = show ? 'none' : '';
  if(_ppInput) _ppInput.style.display = show ? '' : 'none';
  // 월 약정임금 (직접 입력)
  const _maDisp = document.getElementById('pi-row-monthly-agreed');
  const _maInput = document.getElementById('pi-row-monthly-agreed-input');
  if(_maDisp) _maDisp.style.display = show ? 'none' : '';
  if(_maInput) _maInput.style.display = show ? '' : 'none';
  // 통상시급 표시 (무계약: 숨김)
  const _hwDisp = document.getElementById('pi-row-hourly-wage-disp');
  if(_hwDisp) _hwDisp.style.display = show ? 'none' : '';
  // 고정 연장/야간/휴일근로수당 (산정기준 상단 — 계약서 파생이므로 무계약: 숨김)
  if(show){
    ['pi-row-fixed-ot-disp','pi-row-fixed-night-disp','pi-row-fixed-hol-disp'].forEach(id=>{
      const el = document.getElementById(id); if(el) el.style.display = 'none';
    });
  }
  // 과세 기준 부양가족 수
  const _tdDisp = document.getElementById('pi-row-tax-dependents-disp');
  const _tdInput = document.getElementById('pi-row-tax-dependents-input');
  if(_tdDisp) _tdDisp.style.display = show ? 'none' : '';
  if(_tdInput) _tdInput.style.display = show ? '' : 'none';
  // 근태 관리 (무계약: 숨김)
  const _attRow = document.getElementById('pi-row-attendance');
  if(_attRow) _attRow.style.display = show ? 'none' : '';
  if(show){
    const _retroAtt = document.getElementById('pi-retro-attendance-row');
    if(_retroAtt) _retroAtt.style.display = 'none';
  }
  // 근로 실적 섹션 전체 (무계약: 숨김)
  const _wpSec = document.getElementById('pi-work-perf-section');
  if(_wpSec) _wpSec.style.display = show ? 'none' : '';
  // 계약 없을 때 수당 표시 wrap (항상 숨김 — 무계약은 연장·야간·휴일 미사용)
  const _simpWrap = document.getElementById('pi-ot-pay-simple-wrap');
  if(_simpWrap) _simpWrap.style.display = 'none';
  // 연차 사용내역·연차수당 (무계약: 숨김)
  const _annualSec = document.getElementById('pi-annual-section');
  if(_annualSec) _annualSec.style.display = show ? 'none' : '';
  // 고용보험 (공제) · 고용보험정산 (무계약: 가입대상 아님 → 숨김)
  const _empRow = document.getElementById('pi-row-employ-fixed');
  if(_empRow) _empRow.style.display = show ? 'none' : '';
  const _empAdjRow = document.getElementById('pi-row-empins-adj');
  if(_empAdjRow) _empAdjRow.style.display = show ? 'none' : '';
}

// ── 과세 기준 부양가족 수 변경 콜백 ──
function _onPITaxDependentsChange(){
  calcPI(); // 소득세 재계산 트리거
}

//   forceOverwrite=true  → 기존 값과 무관하게 항상 덮어씀 (직원 선택·연월 변경 시)
//   forceOverwrite=false → 이미 값이 있으면 readonly·배지만 재적용 (수정 모드 복원 시)
//   일용직은 날짜별 수동 입력이므로 항상 스킵.
// ──────────────────────────────────────────────────────────────────────────────
function _applyPIDefaultWorkDays(forceOverwrite){
  if(!piContract) return;
  // 무계약 인원(대표자·등기임원·특수관계인): 근로일수 자동입력 없음 (2026-09-18)
  if(piContract.is_virtual) return;
  _updatePIProrationHint(); // 일할계산 방식 안내 (2026-09-17)
  // 수정 모드: 저장된 근로일수·총근로시간 보존 (자동입력 덮어쓰기 금지, max·배지만 갱신)
  if(typeof piEditPayrollId !== 'undefined' && piEditPayrollId) forceOverwrite = false;
  const cType = piContract.contract_type || '';
  // 일용직은 자동 계산 제외 (날짜별 입력)
  if(cType ===CONTRACT_TYPE.DAILY) return;

  const yr = parseInt(document.getElementById('pi-year')?.value)  || 0;
  const mo = parseInt(document.getElementById('pi-month')?.value) || 0;
  if(!yr || !mo) return;

  const wdEl = document.getElementById('pi-work-days');
  const thEl = document.getElementById('pi-total-hours');
  if(!wdEl || !thEl) return;

  // ── max 속성: 급여산정기간 소정근로일수 기준 ──
  const _coP0 = (allCompanies||[]).find(c => c.id === (currentGlobalCompanyId || document.getElementById('pi-company')?.value || ''));
  const _prorationMethod0 = _coP0?.proration_method || '30day_fixed';
  let _maxWorkDays = 31;
  if(piContract){
    const _res = _calcPIDefaultWorkDays(piContract, yr, mo);
    if(_res && _res.workDays > 0) _maxWorkDays = _res.workDays;
  }
  if(_prorationMethod0 === '30day_fixed') _maxWorkDays = Math.max(_maxWorkDays, 30); // 만근 30일 기준 (2026-09-17)
  wdEl.max = _maxWorkDays;

  // 수정 모드 복원(forceOverwrite=false): 이미 값 있으면 종료 (readonly 자동계산 — 2026-09-17)
  if(!forceOverwrite){
    const existWd = parseFloat(wdEl.value) || 0;
    const existTh = parseFloat(thEl.value) || 0;
    if(existWd > 0 || existTh > 0) return;
  }

  const result = _calcPIDefaultWorkDays(piContract, yr, mo);
  if(result.workDays <= 0) return;

  // 결근일 차감: 근태 관리대장 기록 우선 (공휴일은 유급 → 결근일수에서 제외)
  let absentDays = _getPIAbsentDaysFromLedger();
  if (absentDays <= 0) {
    absentDays = (typeof _getPIAbsentDays === 'function') ? _getPIAbsentDays() : 0;
    const _absDatesEl2 = document.getElementById('pi-absent-dates');
    if (_absDatesEl2 && _absDatesEl2.value && typeof getKoreanHolidays === 'function') {
      try {
        const _holSet2 = getKoreanHolidays(yr);
        absentDays = _absDatesEl2.value.split(',').filter(dt => !_holSet2.has(dt)).length;
      } catch(e) {}
    }
  }
  let finalWorkDays = Math.max(0, result.workDays - absentDays);

  // 30일 고정 기준: 만근을 30일로 보고 결근일수만 차감 (부분월·입퇴사월 제외 — 2026-09-17)
  if(_prorationMethod0 === '30day_fixed' && result.mode === 'full'){
    finalWorkDays = Math.max(0, 30 - Math.min(absentDays, 30));
  }

  wdEl.value = finalWorkDays;
  // 총 근로시간은 자동계산 함수로 세팅 (thEl 직접 세팅 제거)
  if(typeof calcPITotalHours === 'function') calcPITotalHours();
  else thEl.value = result.totalHours; // fallback

  // calcPI 재트리거
  if(typeof calcPIWorkActual === 'function') calcPIWorkActual();
  else if(typeof calcPI === 'function') calcPI();
}

// ──────────────────────────────────────────────────────────────────────────────
// _getPIFullMonthWorkDays()
//   현재 선택된 계약·연·월 기준으로 근로일수 입력 상한을 반환한다.
//
//   ■ 계약직(계약직/계약직 수습)이고 해당 월에 급여산정 종료일(or 계약 만료일)이
//     존재하는 경우 → 종료일까지의 소정근로일수(partial)를 상한으로 사용.
//
//   ■ 정규직 수습 / 계약직 수습이고 해당 월에 수습 종료일이 존재하는 경우
//     → 수습 종료일까지의 소정근로일수를 상한으로 사용.
//     (케이스② split: 수습+확정 합산 상한 = 월 만근일수, 각 파트는 별도 검증)
//
//   ■ 그 외(정규직 만근·이달 전체) → 월 만근 소정근로일수 반환
//     · work_days_per_month 계약 필드 우선
//     · 없으면 해당 월 소정근로일(월~금 or 월~토) 카운팅
//
//   - piContract 없으면 0 반환
// ──────────────────────────────────────────────────────────────────────────────
function _getPIFullMonthWorkDays(){
  if(!piContract) return 0;
  const yr = parseInt(document.getElementById('pi-year')?.value)  || 0;
  const mo = parseInt(document.getElementById('pi-month')?.value) || 0;
  if(!yr || !mo) return 0;

  const cType      = piContract.contract_type || '';
  const isFixed    = cType === CONTRACT_TYPE.FIXED || cType === CONTRACT_TYPE.FIXED_PROBATION;
  const isProb     = cType ===CONTRACT_TYPE.REGULAR_PROBATION || cType ===CONTRACT_TYPE.FIXED_PROBATION;
  const dpw        = parseFloat(piContract.work_days_per_week) || 5;

  // ── 급여산정기간 기준으로 만근일수 계산 ──────────────────────────────
  const _coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
  const _co   = allCompanies.find(c => c.id === _coId);
  const _ppMo = _co?.pay_period_month || 'current_month';
  const _ppDay = parseInt(_co?.pay_period_day) || 1;
  let ppStart, ppEnd;
  if(_ppMo === 'prev_month'){
    ppStart = new Date(yr, mo - 2, _ppDay);
    ppEnd   = new Date(yr, mo - 1, _ppDay);
    ppEnd.setDate(ppEnd.getDate() - 1);
  } else {
    ppStart = new Date(yr, mo - 1, _ppDay);
    ppEnd   = new Date(yr, mo, _ppDay);
    ppEnd.setDate(ppEnd.getDate() - 1);
  }

  // 만근 소정근로일수 (급여산정기간 기준)
  const fullMonthDays = _countWorkDays(ppStart, ppEnd, dpw);

  // ── 수습: 수습 종료일이 급여산정기간 내면 잔여일수로 상한 제한
  if(isProb){
    const probEndRaw = _calcProbationEndDate(piContract);
    if(probEndRaw){
      const probEndDate = new Date(probEndRaw);
      if(probEndDate >= ppStart && probEndDate < ppEnd){
        // 급여산정기간 시작 ~ 수습종료일 소정근로일수
        const remainingDays = _countWorkDays(ppStart, probEndDate, dpw);
        return Math.min(remainingDays, fullMonthDays);
      }
      if(probEndDate < ppStart) return 0; // 수습 만료 달 이후
    }
  }

  // ── 계약직: 급여산정 종료일(or 계약 만료일)이 급여산정기간 내면 상한 제한
  if(isFixed){
    const seRaw = piContract.salary_end_date || piContract.contract_end;
    if(seRaw){
      const endDate = new Date(seRaw);
      if(endDate >= ppStart && endDate <= ppEnd){
        const remainingDays = _countWorkDays(ppStart, endDate, dpw);
        return Math.min(remainingDays, fullMonthDays);
      }
      if(endDate < ppStart) return 0;
    }
  }

  return fullMonthDays;
}

// ── 근태 관리대장 기반 결근일수 (산정기간 내, 공휴일 제외) ──
function _getPIAbsentDaysFromLedger(){
  const ppStart = document.getElementById('pi-pay-period-start')?.value || '';
  const ppEnd   = document.getElementById('pi-pay-period-end')?.value || '';
  const empId   = document.getElementById('pi-employee')?.value || '';
  const yr = parseInt(document.getElementById('pi-year')?.value) || 0;
  let entries = [];
  if(typeof window._atlLedgerCache !== 'undefined' && Array.isArray(window._atlLedgerCache)){
    window._atlLedgerCache.filter(l => l.employee_id === empId).forEach(ledger => {
      try { entries = entries.concat(JSON.parse(ledger.month_data || '[]')); } catch(e) {}
    });
  }
  let holSet = new Set();
  if (typeof getKoreanHolidays === 'function') { try { holSet = new Set(getKoreanHolidays(yr)); } catch(e){} }
  const dpw = piContract ? (parseFloat(piContract.work_days_per_week) || 5) : 5;
  const dates = new Set();
  entries.forEach(e => {
    if(e.type !== 'absent') return;
    const expanded = (typeof _atlExpandDateRange === 'function')
      ? _atlExpandDateRange(e.date, e.dateTo || '') : [e.date];
    expanded.forEach(d => {
      if(ppStart && d < ppStart) return;
      if(ppEnd && d > ppEnd) return;
      if(holSet.has(d)) return; // 공휴일은 유급 → 차감 제외
      const _dow = new Date(d + 'T00:00:00').getDay();
      if (dpw >= 6 ? _dow === 0 : (_dow === 0 || _dow === 6)) return; // 소정근로일 아님 → 근로일수 차감 제외
      dates.add(d);
    });
  });
  return dates.size;
}

// ──────────────────────────────────────────────────────────────────────────────
// _applyPIPayDate(forceOverwrite)
//   고객사 pay_day × 선택된 연월 기준으로 지급일을 자동 계산하여 입력한다.
//
//   ■ 지급일 계산 규칙
//     - pay_day(숫자 or "25일" 형태) 파싱 → parseInt()
//     - 해당 월의 pay_day 일자로 날짜 문자열 구성 (YYYY-MM-DD)
//     - pay_day가 해당 월 말일 초과이면 말일(예: 30일→2월28일)
//
//   ■ readonly 제어
//     - 일용직: readonly 해제, 배지 숨김
//     - 정규직/계약직 모두: readonly 적용, 배지 "고객사 설정 자동입력" 표시
//     - pay_day 미설정 고객사: readonly 해제, 배지 "지급일 미설정" 경고
// ──────────────────────────────────────────────────────────────────────────────

// ──────────────────────────────────────────────────────────────────────────────
// 결근일 관리
// ──────────────────────────────────────────────────────────────────────────────
function _getPIAbsentDays(){
  const hidden = document.getElementById('pi-absent-dates');
  return hidden && hidden.value ? hidden.value.split(',').length : 0;
}

function _applyPIPayDate(forceOverwrite){
  const pdEl    = document.getElementById('pi-paydate');
  const badgeEl = document.getElementById('pi-paydate-badge');
  if(!pdEl) return;

  // ── 날짜 직접 입력: 근로계약이 없는 가상 인원(대표자/등기임원/특수관계인 본인)만 허용 ──
  const isVirtual = !piContract || !!piContract.is_virtual;
  if(isVirtual){
    pdEl.readOnly = false;
    pdEl.classList.remove('pi-input-locked');
    if(badgeEl) badgeEl.style.display = 'none';
    return;
  }

  // ── 해지계약(TERMINATED): 근로기준법 제36조 — 해지(퇴직)일로부터 14일 이내 지급 의무 ──
  //   지급일은 해지일+14일(법정 기한)로 강제. 기존 값이 법정 기한 내면 유지.
  const _isTerminatedPI = piContract.status === CONTRACT_STATUS.TERMINATED;
  const _termDatePI     = _isTerminatedPI ? (piContract.terminate_date || piContract.contract_end || '') : '';
  if(_isTerminatedPI && _termDatePI){
    pdEl.readOnly = true;
    pdEl.classList.add('pi-input-locked');
    const _tdD = new Date(_termDatePI + 'T00:00:00');
    const _dlD = new Date(_tdD);
    _dlD.setDate(_dlD.getDate() + 14);
    const _dlStr = `${_dlD.getFullYear()}-${String(_dlD.getMonth()+1).padStart(2,'0')}-${String(_dlD.getDate()).padStart(2,'0')}`;
    const _curVal = pdEl.value || '';
    if(!_curVal || forceOverwrite || _curVal > _dlStr){ // 빈 값·덮어쓰기·기한 초과 → 강제 보정
      pdEl.value = _dlStr;
    }
    if(badgeEl){
      badgeEl.textContent    = '근로기준법 제36조 · 해지일+14일 이내 지급';
      badgeEl.style.display  = '';
      badgeEl.style.color    = '#b91c1c';
      badgeEl.style.background = '#fee2e2';
      badgeEl.style.border   = '1px solid #fca5a5';
      badgeEl.title          = `해지일 ${_termDatePI} 기준 법정 지급기한 ${_dlStr}`;
    }
    return;
  }

  // ── 근로계약 존재: 지급일은 근로계약이 정한 날짜 → readonly 표시 ──
  pdEl.readOnly = true;
  pdEl.classList.add('pi-input-locked');

  const contractPayDay = piContract?.pay_day;
  const payDayNum = parseInt(String(contractPayDay || '').replace(/[^0-9]/g, '')) || 0;

  if(!payDayNum){
    // 지급일 누락 계약(해지 등 — 홀드 이슈): 별도 안내 없이 빈 값 readonly 유지
    if(badgeEl){
      badgeEl.style.display = 'none';
      badgeEl.style.color=''; badgeEl.style.background=''; badgeEl.style.border=''; badgeEl.title='';
    }
    return;
  }

  const yr = parseInt(document.getElementById('pi-year')?.value)  || new Date().getFullYear();
  const mo = parseInt(document.getElementById('pi-month')?.value) || (new Date().getMonth() + 1);

  // 지급일 날짜 구성: pay_day일이 해당 월 말일 초과이면 말일로 clamp
  const lastDayOfMonth = new Date(yr, mo, 0).getDate();
  const day = Math.min(payDayNum, lastDayOfMonth);
  const moStr  = String(mo).padStart(2, '0');
  const dayStr = String(day).padStart(2, '0');
  const payDateStr = `${yr}-${moStr}-${dayStr}`;

  // 기존 값 있고 강제 덮어쓰기 아니면 값 유지
  if(!forceOverwrite && pdEl.value && pdEl.value !== '') {
    // 값 유지, 배지만 갱신
  } else {
    pdEl.value = payDateStr;
  }

  if(badgeEl){
    badgeEl.textContent   = `근로계약서 설정: 매월${day}일`;
    badgeEl.className = 'pi-paydate-badge-contract';
    badgeEl.style.display = '';
    badgeEl.style.color=''; badgeEl.style.background=''; badgeEl.style.border=''; badgeEl.title='';
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// _calcProbationEndDate(contract)
//   계약 객체에서 수습 종료일(YYYY-MM-DD)을 반환한다.
//   - probation_months > 0: 계약시작일 + probation_months 개월 - 1일
//   - probation_months = 0 or 없음: 계약 전체 기간이 수습 → contract_end 반환
//   - 수습 계약이 아니면 null 반환
// ──────────────────────────────────────────────────────────────────────────────
function _calcProbationEndDate(ct){
  if(!ct) return null;
  if (!window._probationFeatureEnabled) return null; // 수습 기능 OFF
  const isProb = (ct.contract_type ===CONTRACT_TYPE.REGULAR_PROBATION || ct.contract_type ===CONTRACT_TYPE.FIXED_PROBATION);
  if(!isProb) return null;
  const months = ct.probation_months ? Number(ct.probation_months) : 0;
  if(months > 0 && ct.contract_start){
    const d = new Date(ct.contract_start);
    if(isNaN(d.getTime())) return ct.contract_end || null;
    d.setMonth(d.getMonth() + months);
    d.setDate(d.getDate() - 1);
    return fmtLocalDate(d);
  }
  // probation_months 미입력 → 계약 전체 기간이 수습
  return ct.contract_end || null; // null이면 무기한 수습
}

// ──────────────────────────────────────────────────────────────────────────────
// _piProbRatio() / _piProbHourly()
//   수습기간 임금 비율 (2026-09-01 규칙):
//     직접액(direct) = probation_amt ÷ 계약서 월 약정임금, 비율(salary) = pct/100
//   수습 실질 시급 = 통상시급 × 수습비율
//   분리(split) 월·수습 종료 후 월은 1 반환 (폼은 정상값 기준, 비율은 저장 시 수습 행에만 적용)
// ──────────────────────────────────────────────────────────────────────────────
function _piProbRatio(){
  if(!piContract) return 1;
  const baseRatio = (typeof probationRatioOf === 'function') ? probationRatioOf(piContract) : 1;
  if(baseRatio >= 1) return 1;
  const probEnd = (typeof _calcProbationEndDate === 'function') ? _calcProbationEndDate(piContract) : null;
  if(!probEnd) return baseRatio; // 무기한 수습 → 전체 수습
  const yr = parseInt(document.getElementById('pi-year')?.value)  || 0;
  const mo = parseInt(document.getElementById('pi-month')?.value) || 0;
  if(!yr || !mo) return baseRatio;
  const monthStart = `${yr}-${String(mo).padStart(2,'0')}-01`;
  if(monthStart > probEnd) return 1; // 수습 종료 이후 월
  const monthEnd = `${yr}-${String(mo).padStart(2,'0')}-${String(new Date(yr, mo, 0).getDate()).padStart(2,'0')}`;
  if(monthEnd <= probEnd) return baseRatio; // 월 전체 수습
  return 1; // 분리 월 → 폼은 정상값 (저장 시 수습 행에 비율 적용)
}
function _piProbHourly(){
  if(!piContract) return 0;
  const hw = parseFloat(piContract.hourly_wage) || 0;
  const r = _piProbRatio();
  if(r >= 1) return hw;
  return Math.round(hw * r);
}
// 수습기간이면 계약서 정상값 기준 전 지급 항목에 수습비율 적용 (멱등 — calcPI 반복 호출 안전)
function _piApplyProbScale(){
  if(!piContract) return;
  const r = _piProbRatio();
  if(r >= 1) return;
  const sc = v => Math.round((parseFloat(v) || 0) * r);
  setAmountVal('pi-position',      sc(piContract.position_allowance));
  setAmountVal('pi-remote-area',   sc(piContract.remote_area_allowance));
  setAmountVal('pi-site',          sc(piContract.site_allowance));
  setAmountVal('pi-transport',     sc(piContract.self_driving_allowance || piContract.transportation_allowance || piContract.car_maintenance));
  setAmountVal('pi-meal',          sc(piContract.meal_allowance));
  setAmountVal('pi-childcare',     sc(piContract.childcare_allowance));
  setAmountVal('pi-research',      sc(piContract.research_allowance));
}

// ──────────────────────────────────────────────────────────────────────────────
// _checkPIProbationOverrun()
//   현재 선택된 급여 연월이 piContract 의 수습 만료일을 초과하는지 검사한다.
//
//   ① 해당 월 전체(1일~말일)가 수습 기간 이후 → case1-panel 표시, 저장 차단 → true 반환
//   ② 해당 월 중간에 수습 만료일이 껴있음 → case2-panel 표시, 분리 UI 활성 → 'split' 반환
//   ③ 수습 기간 내 → 배너 전체 숨김 → false 반환
// ──────────────────────────────────────────────────────────────────────────────
function _checkPIProbationOverrun(){
  if (!window._probationFeatureEnabled) return false; // 수습 기능 OFF
  const banner   = document.getElementById('pi-prob-overrun-banner');
  const panel1   = document.getElementById('pi-prob-case1-panel');
  const panel2   = document.getElementById('pi-prob-case2-panel');
  const detail   = document.getElementById('pi-prob-overrun-detail');
  if(!banner) return false;

  // 패널 숨김 헬퍼
  const hideAll = () => {
    banner.style.display = 'none';
    if(panel1) panel1.style.display = 'none';
    if(panel2) panel2.style.display = 'none';
  };

  // 수습 계약이 아니면 배너 전체 숨김
  const isProb = piContract &&
    (piContract.contract_type ===CONTRACT_TYPE.REGULAR_PROBATION || piContract.contract_type ===CONTRACT_TYPE.FIXED_PROBATION);
  if(!isProb){ hideAll(); return false; }

  const yr = parseInt(document.getElementById('pi-year')?.value);
  const mo = parseInt(document.getElementById('pi-month')?.value);
  if(!yr || !mo){ hideAll(); return false; }

  // 해당 월의 시작일 · 말일
  const monthStart = `${yr}-${String(mo).padStart(2,'0')}-01`;
  const lastDay    = new Date(yr, mo, 0).getDate();
  const monthEnd   = `${yr}-${String(mo).padStart(2,'0')}-${String(lastDay).padStart(2,'0')}`;

  const probEnd = _calcProbationEndDate(piContract);
  const fmt = d => d ? `${d.slice(0,4)}년 ${d.slice(5,7)}월 ${d.slice(8,10)}일` : '-';

  if(!probEnd){
    hideAll();
    return false;
  }

  // ── ① 해당 월 전체가 수습 종료일 이후 ──────────────────────────────────────
  if(monthStart > probEnd){
    // case2 숨기고 case1 표시
    if(panel2) panel2.style.display = 'none';
    if(panel1) panel1.style.display = '';
    if(detail){
      detail.innerHTML =
        `<div>· 수습 종료일: <strong style="color:#dc2626;">${fmt(probEnd)}</strong></div>` +
        `<div>· 선택한 급여 월: <strong>${yr}년 ${mo}월</strong> — 수습 기간이 이미 만료된 달입니다.</div>` +
        `<div style="margin-top:4px;color:#b91c1c;font-weight:600;">
          이 달의 급여는 <u>채용확정 근로계약서 기준</u>으로 처리해야 합니다.<br>
          아래 버튼으로 채용확정 계약서를 자동 생성하고 급여를 저장하세요.
         </div>`;
    }
    banner.style.display = '';
    return true; // 저장 차단
  }

  // ── ② 해당 월 중간에 수습 만료일이 껴있음 ─────────────────────────────────
  if(probEnd >= monthStart && probEnd < monthEnd){
    // case1 숨기고 case2 표시
    if(panel1) panel1.style.display = 'none';
    if(panel2) panel2.style.display = '';

    // 채용확정 기간 시작일 계산
    const probEndDateObj = new Date(probEnd);
    const postStartDateObj = new Date(probEndDateObj);
    postStartDateObj.setDate(postStartDateObj.getDate() + 1);
    const postStart = fmtLocalDate(postStartDateObj);

    // 확정 후 고용형태
    const confirmedType = piContract.contract_type ===CONTRACT_TYPE.REGULAR_PROBATION ? CONTRACT_TYPE.REGULAR : CONTRACT_TYPE.FIXED;

    // split-info 렌더링
    const splitInfo = document.getElementById('pi-prob-split-info');
    if(splitInfo){
      splitInfo.innerHTML =
        `<div>· 수습 종료일: <strong style="color:#d97706;">${fmt(probEnd)}</strong></div>` +
        `<div>· 급여 월: <strong>${yr}년 ${mo}월</strong> (${fmt(monthStart)} ~ ${fmt(monthEnd)})</div>` +
        `<div style="margin-top:4px;">
          이 달은 수습 기간(<strong>${fmt(monthStart)} ~ ${fmt(probEnd)}</strong>)과
          채용확정 기간(<strong>${fmt(postStart)} ~ ${fmt(monthEnd)}</strong>)이 혼재합니다.<br>
          아래에 두 기간의 근로일수·시간을 각각 입력하고 <strong>[분리 저장]</strong>을 누르세요.<br>
          <span style="color:#059669;font-size:11px;">저장 시 <strong>${confirmedType}</strong> 계약서가 자동 생성되고 고용형태가 변경됩니다.</span>
         </div>`;
    }

    // 날짜 범위 레이블 업데이트
    const probDatesEl = document.getElementById('pi-prob-split-prob-dates');
    if(probDatesEl) probDatesEl.textContent = `(${monthStart.slice(5,7)}/${monthStart.slice(8,10)} ~ ${probEnd.slice(5,7)}/${probEnd.slice(8,10)})`;
    const postDatesEl = document.getElementById('pi-prob-split-post-dates');
    if(postDatesEl) postDatesEl.textContent = `(${postStart.slice(5,7)}/${postStart.slice(8,10)} ~ ${monthEnd.slice(5,7)}/${monthEnd.slice(8,10)})`;

    // 분리 입력 필드 초기화 (처음 표시 시)
    const wdProbEl  = document.getElementById('pi-prob-wd-prob');
    const whProbEl  = document.getElementById('pi-prob-wh-prob');
    const wdPostEl  = document.getElementById('pi-prob-wd-post');
    const whPostEl  = document.getElementById('pi-prob-wh-post');
    if(wdProbEl && wdProbEl.value === '') wdProbEl.value = '0';
    if(whProbEl && whProbEl.value === '') whProbEl.value = '0';
    if(wdPostEl && wdPostEl.value === '') wdPostEl.value = '0';
    if(whPostEl && whPostEl.value === '') whPostEl.value = '0';

    banner.style.display = '';
    _onProbSplitInputChange(); // 초기 검증 실행
    return 'split'; // 분리 UI 활성 — 일반 저장 차단이지만 분리 저장 버튼으로 처리
  }

  // ── ③ 해당 월 전체가 수습 기간 내 → 정상 ────────────────────────────────
  hideAll();
  return false;
}

// ── 년/월 변경 시 산정기준 즉시 체크 ──
let _prevPIYear = null;
function onPIYearMonthChange(){
  // 연도 변경 시 월 옵션 갱신 (익월 제한)
  const yrEl = document.getElementById('pi-year');
  const curYr = yrEl ? parseInt(yrEl.value) : null;
  if(curYr && curYr !== _prevPIYear){ _prevPIYear = curYr; initPIMonths(); }
  // 급여 입력 섹션이 보이는 상태(고객사 선택된 상태)일 때만 체크
  const inputSection = document.getElementById('pi-input-section');
  if(!inputSection || inputSection.style.display === 'none') return;
  const yr = parseInt(document.getElementById('pi-year')?.value);
  const mo = parseInt(document.getElementById('pi-month')?.value);
  if(!yr || !mo) return;

  // ── 급여 입력 폼이 열려있지 않으면 (대상자 목록 단계) 체크 스킵 ──
  const formSec = document.getElementById('pi-form-section');
  if(!formSec || formSec.style.display === 'none') return;

  // ── 수습 만료일 초과 검사 ──
  const probOverrun = _checkPIProbationOverrun();
  if(probOverrun === true){
    // 케이스①: 월 전체 초과 → 저장 버튼 완전 차단
    _setPIInputLocked(true);
    return;
  }
  if(probOverrun === 'split'){
    // 케이스②: 월 중간 분리 → 일반 저장 버튼 차단, 분리 저장 버튼은 활성(검증 통과 시)
    _setPIInputLocked(true);
    return; // 산정기준 체크 불필요 (분리 저장으로만 처리)
  }

  const stdCheck = _checkPIStandardsReady(yr, mo, currentGlobalCompanyId);
  if(!stdCheck.ok){
    _showPIStandardsWarn(yr, mo, stdCheck.missing);
    // 입력 폼 잠금 (저장 버튼 비활성)
    _setPIInputLocked(true);
  } else {
    _setPIInputLocked(false);
  }

  // ── 연월 변경 시 근로일수·총 근로시간 재계산 (강제 덮어쓰기) ──
  {
    const wdEl = document.getElementById('pi-work-days');
    const thEl = document.getElementById('pi-total-hours');
    // max 속성: piContract 유무와 무관하게 항상 당월 달력 일수로 갱신
    if(wdEl && yr && mo) wdEl.max = new Date(yr, mo, 0).getDate();
    if(wdEl) wdEl.value = 0;
    if(thEl) thEl.value = 0;
    _applyPIDefaultWorkDays(true);
    _piDailyWorkLogApply(); // 상용직 아님 일용직: 일별 공수 그리드 (2026-09-03)
    _applyPIOvertimeAutoFill(); // 추가근무 실적 → 연장/야간/휴일 자동 입력 (2026-09-17)
  }

  // ── 연월 변경 시 연차 현황 재계산 ──
  calcAnnualLeaveTable();

  // ── 연월 변경 시 지급일 재계산 ──
  _applyPIPayDate(true);

  // ── 연월 변경 시에도 임시저장 배너 갱신 ──
  const _empId2 = document.getElementById('pi-employee')?.value;
  if(_empId2){
    piDraftId = null; // 연월 변경 시 초기화
    _checkAndShowPIDraftBanner(_empId2, yr, mo);
  }

  // ── 연월 변경 시 계약서 ↔ 급여 기본급 불일치 경고 갱신 ──
  _piCheckWageGapBanner();
}

// ──────────────────────────────────────────────────────────────────────────────
// _onProbSplitInputChange()
//   케이스② 분리 입력(수습 근로일수 / 채용확정 근로일수)이 변경될 때마다
//   ① 각 파트의 소정근로일수 상한 클램프 (초과 시 자동 교정 + 경고)
//   ② 합계를 현재 입력된 pi-work-days · pi-total-hours 와 비교
//   ③ 분리 저장 버튼 활성/비활성을 제어한다.
// ──────────────────────────────────────────────────────────────────────────────
function _onProbSplitInputChange(){
  const hpd = parseFloat(piContract?.work_hours_per_day) || 8;
  const dpw = parseFloat(piContract?.work_days_per_week) || 5;

  const yr = parseInt(document.getElementById('pi-year')?.value)  || 0;
  const mo = parseInt(document.getElementById('pi-month')?.value) || 0;
  const monthStart = yr && mo ? new Date(yr, mo - 1, 1) : null;
  const monthEnd   = yr && mo ? new Date(yr, mo, 0)     : null;

  // ── 각 파트별 소정근로일수 상한 계산 ──────────────────────────────────────
  // 수습 파트 상한: 월시작 ~ 수습 종료일
  // 확정 파트 상한: 수습 종료 다음날 ~ 월말
  let maxProbDays = Infinity;
  let maxPostDays = Infinity;

  if(piContract && monthStart && monthEnd){
    const probEndRaw = _calcProbationEndDate(piContract);
    if(probEndRaw){
      const probEndDate = new Date(probEndRaw);
      // 수습 파트 상한
      if(probEndDate >= monthStart){
        const cap = _countWorkDays(monthStart, probEndDate < monthEnd ? probEndDate : monthEnd, dpw);
        maxProbDays = Math.round(cap);
      }
      // 확정 파트 상한: 수습 종료일 다음날부터 월말까지
      const postStartDate = new Date(probEndDate);
      postStartDate.setDate(postStartDate.getDate() + 1);
      if(postStartDate <= monthEnd){
        const cap = _countWorkDays(postStartDate, monthEnd, dpw);
        maxPostDays = Math.round(cap);
      } else {
        maxPostDays = 0; // 수습 종료일이 월말이면 확정 파트 없음
      }
    }
  }

  // ── 파트별 클램프 적용 ─────────────────────────────────────────────────────
  const wdProbEl = document.getElementById('pi-prob-wd-prob');
  const whProbEl = document.getElementById('pi-prob-wh-prob');
  const wdPostEl = document.getElementById('pi-prob-wd-post');
  const whPostEl = document.getElementById('pi-prob-wh-post');

  // max 속성: 당월 달력 일수(말일)로 동적 설정
  const _calDaysForSplit = (yr && mo) ? new Date(yr, mo, 0).getDate() : 31;
  if(wdProbEl) wdProbEl.max = _calDaysForSplit;
  if(wdPostEl) wdPostEl.max = _calDaysForSplit;

  if(wdProbEl && maxProbDays !== Infinity){
    const v = parseFloat(wdProbEl.value) || 0;
    if(v > maxProbDays){
      wdProbEl.value = maxProbDays;
      if(whProbEl) whProbEl.value = maxProbDays * hpd;
      if(typeof toast === 'function')
        toast(`수습 기간 근로일수는 ${maxProbDays}일을 초과할 수 없습니다.`, 'warning');
    }
  }
  if(wdPostEl && maxPostDays !== Infinity){
    const v = parseFloat(wdPostEl.value) || 0;
    if(v > maxPostDays){
      wdPostEl.value = maxPostDays;
      if(whPostEl) whPostEl.value = maxPostDays * hpd;
      if(typeof toast === 'function')
        toast(`채용확정 기간 근로일수는 ${maxPostDays}일을 초과할 수 없습니다.`, 'warning');
    }
  }

  // ── 클램프 적용 후 값 재조회 ───────────────────────────────────────────────
  const wdProb  = parseFloat(wdProbEl?.value || 0) || 0;
  const whProb  = parseFloat(whProbEl?.value || 0) || 0;
  const wdPost  = parseFloat(wdPostEl?.value || 0) || 0;
  const whPost  = parseFloat(whPostEl?.value || 0) || 0;

  const totalWd = parseFloat(document.getElementById('pi-work-days')?.value || 0) || 0;
  const totalWh = parseFloat(document.getElementById('pi-total-hours')?.value || 0) || 0;

  const wdSum = wdProb + wdPost;
  const whSum = Math.round((whProb + whPost) * 10) / 10;

  const checkEl  = document.getElementById('pi-prob-split-total-check');
  const saveBtn  = document.getElementById('pi-prob-split-save-btn');

  let msgs = [];
  let valid = true;

  // 근로일수 합계 검증
  if(totalWd > 0){
    if(wdSum !== totalWd){
      msgs.push(`<span style="color:#dc2626;">⚠ 근로일수 합계 ${wdSum}일 ≠ 전체 ${totalWd}일</span>`);
      valid = false;
    } else {
      msgs.push(`<span style="color:#16a34a;">✔ 근로일수 합계 일치 (${wdSum}일)</span>`);
    }
  } else {
    if(wdProb <= 0 && wdPost <= 0){
      msgs.push('<span style="color:#9ca3af;">근로일수를 입력하세요.</span>');
      valid = false;
    }
  }

  // 총근로시간 합계 검증
  if(totalWh > 0){
    if(whSum !== totalWh){
      msgs.push(`<span style="color:#dc2626;">⚠ 총근로시간 합계 ${whSum}h ≠ 전체 ${totalWh}h</span>`);
      valid = false;
    } else {
      msgs.push(`<span style="color:#16a34a;">✔ 총근로시간 합계 일치 (${whSum}h)</span>`);
    }
  }

  // 최소 입력 검증 (둘 다 0이면 안 됨)
  if(wdProb <= 0 && wdPost <= 0){
    valid = false;
  }

  if(checkEl) checkEl.innerHTML = msgs.join(' &nbsp;|&nbsp; ');

  if(saveBtn){
    saveBtn.disabled = !valid;
    saveBtn.style.opacity = valid ? '1' : '0.5';
    saveBtn.style.cursor  = valid ? 'pointer' : 'not-allowed';
  }
}

// ── 급여 입력 폼 잠금/해제 ──
function _setPIInputLocked(locked){
  const saveBtn = document.querySelector('[onclick="savePI()"]') ||
                  document.querySelector('button[onclick*="savePI"]');
  if(saveBtn){
    saveBtn.disabled = locked;
    saveBtn.style.opacity = locked ? '0.4' : '';
    saveBtn.style.cursor  = locked ? 'not-allowed' : '';
  }
}

// ── 산정기준 경고 모달 표시 ──
function _showPIStandardsWarn(yr, mo, missing){
  const moStr = String(mo).padStart(2,'0');
  const msgEl = document.getElementById('pi-standards-warn-msg');
  if(msgEl){
    msgEl.innerHTML =
      `<span style="color:#d97706;">${yr}년 ${moStr}월</span> 급여 입력을 위한<br>` +
      `연도별 산정기준을 먼저 업데이트하셔야 입력할 수 있습니다.<br>` +
      `<span style="font-size:12px;color:#9ca3af;font-weight:400;">미등록: ${missing.join(', ')}</span>`;
  }
  openModal('pi-standards-warn-modal');
}

// ── 현재 급여 지급 년월 기준 적용 요율 조회 ──
// 적용기간 내 요율이 없으면 최신 요율을 지속 적용 (갱신되지 않아도 유효)
function _getPIRates(){
  const yr = parseInt(document.getElementById('pi-year')?.value) || new Date().getFullYear();
  const mo = parseInt(document.getElementById('pi-month')?.value) || (new Date().getMonth()+1);
  const payDate = `${yr}-${String(mo).padStart(2,'0')}-01`;
  const find = (type) => {
    // ① 적용기간 내 정확히 매칭되는 요율
    let r = _allInsuranceRates.find(r=>
      r.insurance_type===type && payDate >= r.period_start && payDate <= r.period_end
    );
    // ② 매칭 실패 시: 해당 유형의 최신 요율 (period_end 기준 내림차순)
    if(!r){
      const candidates = _allInsuranceRates.filter(r=>r.insurance_type===type);
      candidates.sort((a,b)=>(b.period_end||'').localeCompare(a.period_end||''));
      r = candidates[0] || null;
    }
    return r;
  };
  const pension  = find('national_pension');
  const health   = find('health');
  const ltcare   = find('long_term_care');
  const employ   = find('employment');
  return {
    pensionRate:  pension ? pension.rate/100  : 0.045,
    pensionCap:   pension ? (pension.cap_amount||6370000) : 6370000,
    healthRate:   health  ? health.rate/100   : 0.03545,
    ltcareRate:   ltcare  ? ltcare.rate/100   : 0.1295,  // 건강보험료 대비
    employRate:   employ  ? employ.rate/100   : 0.009,
    // 라벨용
    pensionLabel: pension  ? `${pension.rate}%, 상한 ${(pension.cap_amount||6370000).toLocaleString('ko-KR')}원` : '4.5%',
    healthLabel:  health   ? `${health.rate}%`  : '3.545%',
    ltcareLabel:  ltcare   ? `${ltcare.rate}%`  : '12.95%',
    employLabel:  employ   ? `${employ.rate}%`  : '0.9%',
  };
}

// ── 4대보험 적용 기준에 따라 공제 영역 UI 전환 ──
function _switchInsuranceModeUI(){
  const isFixed = _getPIInsuranceBasis() === 'fixed_amount';
  const autoBlock  = document.getElementById('pi-ded-auto-block');
  const fixedBlock = document.getElementById('pi-ded-fixed-block');
  if(autoBlock)  autoBlock.style.display  = isFixed ? 'none' : '';
  if(fixedBlock) fixedBlock.style.display = isFixed ? '' : 'none';
}

// ── 일용직 가산수당 기준 임금 (근로기준법 제56조) ──
// 연장·야간·휴일근로 가산 기준 = 통상시급이 아닌 **일급여** 기준
//   → 일급여 ÷ 1일 소정근로시간 을 가산 단위 임금으로 사용
//   (5인 미만 사업장은 _getLegalMultiplier에서 ×1.0 → 가산 없음 처리)
function _piOtBaseRate(hw){
  if(!piContract || piContract.contract_type !== CONTRACT_TYPE.DAILY) return hw;
  const _dw  = parseFloat(piContract.daily_wage) || 0;
  const _hpd = parseFloat(piContract.work_hours_per_day) || 8;
  if(_dw > 0 && _hpd > 0) return _dw / _hpd;
  return hw;
}

// ── 해당 월의 일용직 근로일수·근로시간 합산 (4대보험 월 8일 판정용) ──
// 일용직은 계약의 연속성과 무관하게, 해당 월에 근로실적이 있는 **이전 계약**까지
// 모든 확정 급여 레코드의 근로일수·시간을 합산한다. (국민연금법·건강보험법 — 월 8일 이상)
function _piMonthlyWorkTotals(){
  const _empId = document.getElementById('pi-employee')?.value || '';
  const _yr = parseInt(document.getElementById('pi-year')?.value) || 0;
  const _mo = parseInt(document.getElementById('pi-month')?.value) || 0;
  let _days  = parseFloat(document.getElementById('pi-work-days')?.value || 0) || 0;     // 현재 입력
  let _hours = parseFloat(document.getElementById('pi-total-hours')?.value || 0) || 0;   // 현재 입력
  if(_empId && _yr && _mo){
    const _coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value || '';
    (allPayrolls || []).forEach(p => {
      if(p.is_draft) return;
      if(piEditPayrollId && p.id === piEditPayrollId) return; // 현재 편집 중 레코드 제외
      if(p.employee_id !== _empId) return;
      if(_coId && p.company_id && p.company_id !== _coId) return; // 동일 고객사만
      if(Number(p.pay_year) !== _yr || Number(p.pay_month) !== _mo) return;
      _days  += parseFloat(p.work_days) || 0;
      _hours += parseFloat(p.total_work_hours) || 0;
    });
  }
  return { days: _days, hours: _hours };
}

// ──────────────────────────────────────────────────────────────────────────────
// _calcFixedHoursFromSchedule(scheduleJson, workHoursPerDay, hourlyWage)
//   근무시간표(schedule_json)를 기준으로 고정 연장·야간·휴일근로시간과 수당을 계산.
//
//   ■ 연장근로: 일 소정근로시간(workHoursPerDay) 초과분 → 월 환산 (×4.345주)
//   ■ 야간근로: 22:00~06:00 근무시간 → 월 환산
//   ■ 휴일근로: 토·일(휴일) 활성 근무시간 → 월 환산
//
//   반환: { otHours, nightHours, holHours, otPay, nightPay, holPay }
// ──────────────────────────────────────────────────────────────────────────────
function _calcFixedHoursFromSchedule(scheduleJson, hourlyWage, companyId){
  const STATUTORY_DAILY = 8 * 60;
  const STATUTORY_WEEKLY = 40 * 60;
  const NIGHT_START = 22 * 60, NIGHT_END = 30 * 60;
  const hw = parseFloat(hourlyWage) || 0;
  const result = {
    otHours:0, nightHours:0, holHours:0, holOtHours:0,
    otPay:0, nightPay:0, holPay:0,
    otRegularHours:0, otHolHours:0, nightWdayHours:0, nightSunHours:0,
    // 토요일 40h 충당·토/일 분리 (2026-08-14 규칙)
    weekStatHoursW:0, satFillHoursW:0, satHolHoursW:0,
    satHolHours:0, satHolOtHours:0, sunHolHours:0, sunHolOtHours:0,
  };

  if(!scheduleJson) return result;

  let sched;
  try { sched = typeof scheduleJson === 'string' ? JSON.parse(scheduleJson) : scheduleJson; }
  catch(e){ return result; }
  if(!Array.isArray(sched) || !sched.length) return result;

  // 전역 WEEK_TO_MONTH (contract-form.js) 참조, 없으면 폴백
  const WEEKS_PER_MONTH = typeof WEEK_TO_MONTH !== 'undefined' ? WEEK_TO_MONTH : 365/12/7;

  // ── 주 40시간 상한 적용을 위한 소정근로 누적 (분) ──
  let _totalStatMins = 0;
  let _satMins = 0;          // 토요일 근무 (40h 충당 대상)
  let _sunHolMins = 0, _sunHolOtMins = 0; // 일요일 휴일(주휴일)

  sched.forEach(d => {
    if(!d.active) return;
    const isHoliday = d.day === 'sun' || d.day === 'sat';   // 토·일 모두 휴일근로 (2026-08-14 규칙)
    const isSat = d.day === 'sat';
    let dayMins = 0; // 일 단위 합산 후 8h 초과분 → 휴일연장

    (d.shifts||[]).forEach(sh => {
      if(!sh.start || !sh.end) return;
      const _parseTime = t => { const m = t.match(/^(\d{1,2}):(\d{2})$/); return m ? parseInt(m[1])*60+parseInt(m[2]) : null; };
      const startMin = _parseTime(sh.start);
      let   endMin   = _parseTime(sh.end);
      if(startMin === null || endMin === null) return;
      if(endMin <= startMin) endMin += 24 * 60;

      let breakMin = 0;
      (sh.breaks||[]).forEach(b => {
        if(!b.s || !b.e) return;
        const bs = _parseTime(b.s), be = _parseTime(b.e);
        if(bs !== null && be !== null && be > bs) breakMin += be - bs;
        else if(bs !== null && be !== null && be <= bs) breakMin += (be + 24*60) - bs;
      });
      const workMin = endMin - startMin - breakMin;
      if(workMin <= 0) return;

      if(isHoliday){
        dayMins += workMin; // 일 단위로 합산 후 아래에서 분기
      } else {
        // ── 월~금: 1일 8h 초과분 → 일단위 연장, 8h 이내 → 소정근로 누적 (주40h캡) ──
        const dailyOtMin = Math.max(0, workMin - STATUTORY_DAILY);
        result.otRegularHours += (dailyOtMin / 60) * WEEKS_PER_MONTH;
        _totalStatMins += Math.min(workMin, STATUTORY_DAILY);
      }

      // ── 야간근로 (평일/휴일 구분) ──
      const s = startMin, e = endMin;
      const nightOverlap = Math.max(0, Math.min(e, NIGHT_END) - Math.max(s, NIGHT_START))
                         + Math.max(0, Math.min(e, NIGHT_END + 24*60) - Math.max(s, NIGHT_START + 24*60));
      // 야간 시간대와 겹치는 휴게시간 차감
      let nightBrkMin = 0;
      (sh.breaks||[]).forEach(b => {
        if(!b.s || !b.e) return;
        const bs = _parseTime(b.s), be = _parseTime(b.e);
        if(bs === null || be === null) return;
        let be2 = be;
        if(be2 <= bs) be2 += 24 * 60;
        nightBrkMin += Math.max(0, Math.min(be2, NIGHT_END) - Math.max(bs, NIGHT_START))
                     + Math.max(0, Math.min(be2, NIGHT_END + 24*60) - Math.max(bs, NIGHT_START + 24*60));
      });
      const dailyNightMin = Math.max(0, nightOverlap - nightBrkMin);
      const dailyNightH = (dailyNightMin / 60) * WEEKS_PER_MONTH;
      if (isHoliday) {
        result.nightSunHours += dailyNightH;   // 휴일야간 → 휴일근로수당으로 합산
      } else {
        result.nightHours    += dailyNightH;
        result.nightWdayHours += dailyNightH;
      }
    });

    // ── 휴일 일 단위 분기 ──
    if(isHoliday && dayMins > 0){
      if(isSat){
        _satMins += dayMins; // 토요일은 40h 충당 후 잔여만 휴일
      } else {
        // 일요일(주휴일): 전부 휴일 — ≤8h 휴일(1.5배), >8h 휴일연장(2.0배)
        _sunHolMins   += Math.min(dayMins, STATUTORY_DAILY);
        _sunHolOtMins += Math.max(0, dayMins - STATUTORY_DAILY);
      }
    }
  });

  // ── 주 40시간 상한: 소정근로 누적 40h 초과분 → 연장 이관 ──
  if(_totalStatMins > STATUTORY_WEEKLY){
    const weeklyOtMin = _totalStatMins - STATUTORY_WEEKLY;
    result.otRegularHours += (weeklyOtMin / 60) * WEEKS_PER_MONTH;
    _totalStatMins = STATUTORY_WEEKLY;
  }

  // ── 토요일 40h 미달 충당 (2026-08-14 규칙) ──
  // 주중 소정근로 합이 40h 미만이면 토요일 근무를 소정근로로 충당(가산 없음),
  // 40h 초과분만 휴일근로로 인정 (충당은 1일 8h 한도)
  let _satHolW = 0, _satHolOtW = 0;
  if(_satMins > 0){
    const gap = Math.max(0, STATUTORY_WEEKLY - _totalStatMins);
    const fill = Math.min(_satMins, gap, STATUTORY_DAILY);
    if(fill > 0) _totalStatMins += fill;
    result.satFillHoursW = fill / 60;
    const rem = _satMins - fill;
    _satHolW    = Math.min(rem / 60, 8);      // 토요일 휴일기본(≤8h) — 연장과 이중계산 방지
    _satHolOtW  = Math.max(0, (rem / 60) - 8); // 토요일 휴일연장(>8h)
  }
  result.weekStatHoursW = _totalStatMins / 60; // 주중+토요일 충당 소정근로 (주간)
  result.satHolHoursW   = _satHolW;             // 토요일 휴일(주간, 잔여)

  // ── 월 환산 (근로자 유리: 반올림) ──
  result.satHolHours   = Math.round(_satHolW    * WEEKS_PER_MONTH * 10) / 10;
  result.satHolOtHours = Math.round(_satHolOtW  * WEEKS_PER_MONTH * 10) / 10;
  result.sunHolHours   = Math.round(_sunHolMins / 60 * WEEKS_PER_MONTH * 10) / 10;
  result.sunHolOtHours = Math.round(_sunHolOtMins / 60 * WEEKS_PER_MONTH * 10) / 10;

  result.holHours   = Math.round((result.satHolHours + result.satHolOtHours + result.sunHolHours + result.sunHolOtHours) * 10) / 10; // 병합 표시용 (휴일+휴일연장)
  result.holOtHours = Math.round((result.satHolOtHours + result.sunHolOtHours) * 10) / 10;
  result.otHolHours = result.holOtHours;

  // 소수점 1자리 반올림 (근로자 유리: 반올림 후 금액 계산)
  result.otRegularHours= Math.round(result.otRegularHours * 10) / 10;
  result.nightHours    = Math.round(result.nightHours * 10) / 10;
  result.nightWdayHours= Math.round(result.nightWdayHours * 10) / 10;
  result.nightSunHours = Math.round(result.nightSunHours * 10) / 10;
  result.otHours       = Math.round(result.otRegularHours * 10) / 10;

  // 수당 계산 (반올림된 시간 × 가산 기준임금 × 법정할증률)
  // 휴일연장·휴일야간 모두 휴일근로수당으로 합산 (2026-08-14 규칙)
  if(hw > 0){
    const mult = (typeof _piGetMult === 'function' && companyId)
      ? _piGetMult()
      : { overtime: 1.5, night: 0.5, holiday_8h: 1.5, holiday_8h_over: 2.0 };
    const holBaseH = Math.max(0, result.holHours - result.holOtHours); // ≤8h 부분
    const _otHw = _piOtBaseRate(hw); // 일용직: 가산 기준 = 일급여 ÷ 일소정근로시간
    result.otPay    = Math.round(_otHw * result.otRegularHours * mult.overtime);
    result.nightPay = Math.round(_otHw * result.nightHours     * mult.night);
    result.holPay   = Math.round(_otHw * holBaseH * mult.holiday_8h
                       + _otHw * result.holOtHours * mult.holiday_8h_over
                       + _otHw * result.nightSunHours * mult.night);
  }

  return result;
}

// ──────────────────────────────────────────────────────────────────────────────
// _calcDayFixedHours(daySched, hpd)
//   스케줄의 특정 요일(day) 1일에 대한 고정 OT/야간/휴일 시간을 계산.
//   → 근태 차감 시 일별 ≤8h/＞8h 정확 분기에 사용.
//
//   반환: { otH, nightH, holH8(≤8h@150%), holHOvr(＞8h@200%) } (단위: h)
// ──────────────────────────────────────────────────────────────────────────────
function _calcDayFixedHours(daySched, hpd){
  hpd = parseFloat(hpd) || 8;
  const STATUTORY_DAILY = hpd * 60; // 일 소정근로시간(분)
  let otMin = 0, nightMin = 0, holMin = 0;

  if(!daySched || !daySched.active) return { otH:0, nightH:0, holH8:0, holHOvr:0 };

  const isHoliday = daySched.day === 'sun' || daySched.day === 'sat'; // 토·일 모두 휴일근로 (2026-08-14 규칙)
  const _parseTime = t => { const m = (t||'').match(/^(\d{1,2}):(\d{2})$/); return m ? parseInt(m[1])*60+parseInt(m[2]) : null; };

  (daySched.shifts||[]).forEach(sh => {
    if(!sh.start || !sh.end) return;
    const startMin = _parseTime(sh.start);
    let   endMin   = _parseTime(sh.end);
    if(startMin === null || endMin === null) return;
    if(endMin <= startMin) endMin += 24 * 60;

    let breakMin = 0;
    (sh.breaks||[]).forEach(b => {
      if(!b.s || !b.e) return;
      const bs = _parseTime(b.s), be = _parseTime(b.e);
      if(bs !== null && be !== null && be > bs) breakMin += be - bs;
      else if(bs !== null && be !== null && be <= bs) breakMin += (be + 24*60) - bs;
    });
    const workMin = endMin - startMin - breakMin;
    if(workMin <= 0) return;

    if(isHoliday){
      holMin += workMin;  // 토·일: 모든 근로시간 → 휴일
    } else {
      otMin += Math.max(0, workMin - STATUTORY_DAILY);  // 월~금: 8h 초과분만 연장
    }

    // 야간: 22:00~06:00 교차분 (평일·휴일 공통)
    const NIGHT_S = 22*60, NIGHT_E = 30*60;
    const s = startMin, e = endMin;
    nightMin += Math.max(0, Math.min(e, NIGHT_E) - Math.max(s, NIGHT_S))
              + Math.max(0, Math.min(e, NIGHT_E + 24*60) - Math.max(s, NIGHT_S + 24*60));
  });

  const otH     = Math.round(otMin / 60 * 10) / 10;
  const nightH  = Math.round(nightMin / 60 * 10) / 10;
  const holTotal= Math.round(holMin / 60 * 10) / 10;
  const holH8   = Math.min(holTotal, 8);
  const holHOvr = Math.max(holTotal - 8, 0);

  return { otH, nightH, holH8, holHOvr };
}

// ──────────────────────────────────────────────────────────────────────────────
// _getPIFixedHours()
//   piContract의 schedule_json을 기준으로 고정근로시간/수당을 반환.
//   schedule_json이 없으면 계약서에 저장된 값을 fallback으로 사용.
// ──────────────────────────────────────────────────────────────────────────────
function _getPIFixedHours(){
  if(!piContract) return { otHours:0, nightHours:0, holHours:0, otPay:0, nightPay:0, holPay:0 };

  const _sched = piContract.schedule_json || null;
  // 수습기간이면 실질 시급 = 통상시급 × 수습비율 (2026-09-01 규칙)
  let _hw = _piProbHourly();

  if(_sched){
    return _calcFixedHoursFromSchedule(_sched, _hw, piContract.company_id);
  }

  // fallback: 계약서에 저장된 값 (수습기간이면 수습비율 적용)
  const _r = _piProbRatio();
  return {
    otHours:    parseFloat(piContract.fixed_ot_hours)    || 0,
    nightHours: parseFloat(piContract.fixed_night_hours) || 0,
    holHours:   parseFloat(piContract.fixed_hol_hours)   || 0,
    otPay:      Math.round((parseFloat(piContract.fixed_ot_pay)      || 0) * _r),
    nightPay:   Math.round((parseFloat(piContract.fixed_night_pay)   || 0) * _r),
    holPay:     Math.round((parseFloat(piContract.fixed_hol_pay)     || 0) * _r),
  };
}

/**
 * schedule_json에서 특정 날짜의 요일에 해당하는 근무 시작/종료 시각을 반환.
 * @param {string} dateStr - YYYY-MM-DD 형식
 * @param {object|string|null} scheduleJson - schedule_json (객체 또는 JSON 문자열)
 * @param {'start'|'end'} field - 조회할 필드
 * @param {string} fallback - 스케줄 없을 때 기본값 ('09:00' for start, '18:00' for end)
 * @returns {{ hour: number, minute: number }} 24시 기준 시/분
 */
function _getScheduleTimeForDate(dateStr, scheduleJson, field, fallback){
  const [fbH, fbM] = (fallback||'09:00').split(':').map(Number);
  const fallbackObj = { hour: fbH||9, minute: fbM||0 };
  if(!dateStr || !scheduleJson) return fallbackObj;

  let sched;
  try { sched = typeof scheduleJson === 'string' ? JSON.parse(scheduleJson) : scheduleJson; }
  catch(e){ return fallbackObj; }
  if(!Array.isArray(sched) || !sched.length) return fallbackObj;

  // 날짜 → 요일 (0=일, 1=월, ..., 6=토)
  const dayMap = ['sun','mon','tue','wed','thu','fri','sat'];
  const d = new Date(dateStr + 'T00:00:00');
  const dayKey = dayMap[d.getDay()] || 'mon';

  // 해당 요일 찾기
  const daySched = sched.find(s => s.day === dayKey && (s.active === true || s.active === 1 || s.active === 'true'));
  if(!daySched) return fallbackObj;

  // shifts 배열 우선, 없으면 평면 필드
  const raw = (Array.isArray(daySched.shifts) && daySched.shifts.length > 0)
    ? daySched.shifts[0]
    : daySched;
  const timeStr = raw[field] || '';
  if(!timeStr) return fallbackObj;

  const [h, m] = timeStr.split(':').map(Number);
  return { hour: h||9, minute: m||0 };
}

/**
 * 무단 조퇴 시간 합계 (시간 단위)
 * 각 조퇴 기록마다 (정상 퇴근시각 - 조퇴시각)을 누적
 * 정상 퇴근시각: 해당 날짜의 요일별 schedule_json 참조, 없으면 18:00
 */
function _getPIEarlyLeaveHours(){
  const hidden = document.getElementById('pi-earlyleave-data');
  if(!hidden) return 0;
  let data = [];
  try { data = JSON.parse(hidden.value || '[]'); } catch(e){ data = []; }

  // 소급 조퇴 데이터도 포함
  const retroEl = document.getElementById('pi-retro-earlyleave-data');
  if(retroEl){
    try {
      const retro = JSON.parse(retroEl.value || '[]');
      if(Array.isArray(retro) && retro.length > 0) data = data.concat(retro);
      else if(retro && retro.count > 0){
        for(let i=0; i<retro.count; i++) data.push({ time: '17:00' });
      }
    } catch(e){}
  }
  if(!data.length) return 0;

  const sched = piContract?.schedule_json || null;

  let totalHours = 0;
  for(const d of data){
    if(!d.time) continue;
    const [h, m] = d.time.split(':').map(Number);
    const leaveMin = h * 60 + (m||0);

    // 해당 날짜의 요일별 정상 퇴근시각 조회
    const endTime = _getScheduleTimeForDate(d.date, sched, 'end', '18:00');
    const endMin = endTime.hour * 60 + endTime.minute;

    if(leaveMin < endMin){
      totalHours += (endMin - leaveMin) / 60;
    }
  }
  return Math.round(totalHours * 10) / 10;
}

/**
 * 무단 지각 시간 합계 (시간 단위)
 * 각 지각 기록마다 (출근시각 - 정상 출근시각)을 누적
 * 정상 출근시각: 해당 날짜의 요일별 schedule_json 참조, 없으면 09:00
 */
function _getPILateHours(){
  const hidden = document.getElementById('pi-late-data');
  if(!hidden) return 0;
  let data = [];
  try { data = JSON.parse(hidden.value || '[]'); } catch(e){ data = []; }

  // 소급 지각 데이터도 포함
  const retroEl = document.getElementById('pi-retro-late-data');
  if(retroEl){
    try {
      const retro = JSON.parse(retroEl.value || '[]');
      if(Array.isArray(retro) && retro.length > 0) data = data.concat(retro);
      else if(retro && retro.count > 0){
        for(let i=0; i<retro.count; i++) data.push({ time: '10:00' });
      }
    } catch(e){}
  }
  if(!data.length) return 0;

  const sched = piContract?.schedule_json || null;

  let totalHours = 0;
  for(const d of data){
    if(!d.time) continue;
    const [h, m] = d.time.split(':').map(Number);
    const arriveMin = h * 60 + (m||0);

    // 해당 날짜의 요일별 정상 출근시각 조회
    const startTime = _getScheduleTimeForDate(d.date, sched, 'start', '09:00');
    const startMin = startTime.hour * 60 + startTime.minute;

    if(arriveMin > startMin){
      totalHours += (arriveMin - startMin) / 60;
    }
  }
  return Math.round(totalHours * 10) / 10;
}

// ──────────────────────────────────────────────────────────────────────────────
// calcPITotalHours()
//   총 근로시간 자동계산:
//     기본근로시간 = 근로일수 × 일 소정근로시간(hpd)
//     총 근로시간 = 기본근로시간 + 고정(연장+야간+휴일) + 추가(연장+야간+휴일)
//   결과를 pi-total-hours 에 반영 (읽기전용 필드).
//   calcPIWorkActual() 과 연장·야간·휴일 oninput 에서 호출됨.
// ──────────────────────────────────────────────────────────────────────────────
/**
 * 산정기준의 고정 연장/야간/휴일근로수당 행 갱신 (근무시간표 기준).
 * 5인 미만/이상 판정 확정 후에도 가산액이 바뀌므로 calcPI에서 매번 재호출 (2026-09-17).
 */
function _updatePIFixedTopRows(){
  const _fotDisp = document.getElementById('pi-fixed-ot-pay-disp-top');
  const _fniDisp = document.getElementById('pi-fixed-night-pay-disp-top');
  const _fhoDisp = document.getElementById('pi-fixed-hol-pay-disp-top');
  const _fotRow  = document.getElementById('pi-row-fixed-ot-disp');
  const _fniRow  = document.getElementById('pi-row-fixed-night-disp');
  const _fhoRow  = document.getElementById('pi-row-fixed-hol-disp');
  const _fixed   = _getPIFixedHours();
  const _fmtH  = h => h > 0 ? ` (${h}h/월)` : '';
  if(_fotDisp) _fotDisp.textContent = _fixed.otPay > 0 ? won(_fixed.otPay) + _fmtH(_fixed.otHours) : '0원';
  if(_fniDisp) _fniDisp.textContent = _fixed.nightPay > 0 ? won(_fixed.nightPay) + _fmtH(_fixed.nightHours) : '0원';
  if(_fhoDisp) _fhoDisp.textContent = _fixed.holPay > 0 ? won(_fixed.holPay) + _fmtH(_fixed.holHours) : '0원';
  if(_fotRow)  _fotRow.style.display  = _fixed.otPay > 0 ? '' : 'none';
  if(_fniRow)  _fniRow.style.display  = _fixed.nightPay > 0 ? '' : 'none';
  if(_fhoRow)  _fhoRow.style.display  = _fixed.holPay > 0 ? '' : 'none';
  // 계약정보 카드: 고정 연장/야간/휴일 근로 시간·금액 (0이 아니면 표시 — 2026-09-18)
  const _cfi = document.getElementById('pi-contract-fixed-info');
  if(_cfi){
    const _cfParts = [];
    if(_fixed.otHours > 0 || _fixed.otPay > 0)    _cfParts.push(`<b>고정 연장근로:</b> ${_fixed.otHours}h/월 · ${won(_fixed.otPay)}`);
    if(_fixed.nightHours > 0 || _fixed.nightPay > 0) _cfParts.push(`<b>고정 야간근로:</b> ${_fixed.nightHours}h/월 · ${won(_fixed.nightPay)}`);
    if(_fixed.holHours > 0 || _fixed.holPay > 0)   _cfParts.push(`<b>고정 휴일근로:</b> ${_fixed.holHours}h/월 · ${won(_fixed.holPay)}`);
    _cfi.innerHTML = _cfParts.length ? _cfParts.join('<br>') : '';
  }
}

function calcPITotalHours(){
  const thEl = document.getElementById('pi-total-hours');
  if(!thEl) return;

  const workDays = parseFloat(document.getElementById('pi-work-days')?.value || 0) || 0;
  // 추가(수동입력) 연장·야간·휴일
  const otH      = parseFloat(document.getElementById('pi-ot-hours')?.value   || 0) || 0;
  const nightH   = parseFloat(document.getElementById('pi-night-hours')?.value|| 0) || 0;
  const holH     = parseFloat(document.getElementById('pi-hol-hours')?.value  || 0) || 0;
  // 고정(근무시간표 기준 자동계산) 연장·야간·휴일
  const _fixed   = _getPIFixedHours();
  const _fotH    = _fixed.otHours;
  const _fniH    = _fixed.nightHours;
  const _fhoH    = _fixed.holHours;

  // 일 소정근로시간: 계약서가 있으면 계약서 기준, 없으면 8h 기본
  const hpd = piContract ? (parseFloat(piContract.work_hours_per_day) || 8) : 8;

  const basicHours = workDays * hpd;
  // ── 조퇴·지각 시간 차감 ──
  const earlyLeaveHours = (typeof _getPIEarlyLeaveHours === 'function') ? _getPIEarlyLeaveHours() : 0;
  const lateHours       = (typeof _getPILateHours === 'function')       ? _getPILateHours()       : 0;
  const deductionHours  = earlyLeaveHours + lateHours;

  // ── 결근일의 고정 연장·야간·휴일근로 시간 차감 (금액 차감과 동일 값 — 2026-09-17) ──
  const _readNeg = id => {
    const el = document.getElementById(id);
    if(!el) return 0;
    const v = parseFloat(String(el.value||'').replace(/[^0-9.\-]/g,'')) || 0;
    return v < 0 ? v : 0;
  };
  const _fixedDedH = _readNeg('pi-ded-ot-hours-disp') + _readNeg('pi-ded-night-hours-disp') + _readNeg('pi-ded-hol-hours-disp');

  const total = basicHours + _fotH + _fniH + _fhoH + otH + nightH + holH - deductionHours + _fixedDedH;

  // 소수점 1자리까지 (0.5 단위 입력이므로)
  thEl.value = Math.round(total * 10) / 10 || 0;
}

// ── 근로 실적 자동 산출 ──
// 근로일수 / OT·야간·휴일 시간 입력 시 계약서 기반 금액 자동 산출 후 표시
// 실제 기본급·수당 입력 필드는 직접 건드리지 않음 (사용자 수정 우선)
/* ── 상용직 아님 일용직: 일별 근로실적(공수) 그리드 (2026-09-03) ──
   노무비지급명세서 형식 — 매일 공수(0.5 단위) 입력 → 노무비 = 공수×단가
   합계 공수 → pi-work-days 반영 → 기존 calcPI 파이프라인으로 지급액 계산 */
function _piDailyWorkLogActive(){
  return !!(piContract && piContract.contract_type === CONTRACT_TYPE.DAILY
    && (piContract.daily_worker_type || 'daily') !== 'fulltime');
}
/** 단가: 계약의 일급여(daily_wage) — pi-base는 calcPI가 월 실제지급액으로 덮어쓰므로 사용 금지 */
function _piDailyWorkLogUnit(){
  return parseFloat(piContract?.daily_wage) || 0;
}
function _piDailyWorkLogPayload(){
  const days = [];
  document.querySelectorAll('input[data-pi-dwl]').forEach(el => {
    const q = parseFloat(el.value) || 0;
    if(q > 0) days.push({ d: parseInt(el.getAttribute('data-pi-dwl'), 10), q });
  });
  return JSON.stringify({ days, unit: _piDailyWorkLogUnit() });
}
function _piDailyWorkLogInput(){
  let sum = 0;
  const unit = _piDailyWorkLogUnit();
  document.querySelectorAll('input[data-pi-dwl]').forEach(el => {
    const q = parseFloat(el.value) || 0;
    sum += q;
    const d = parseInt(el.getAttribute('data-pi-dwl'), 10);
    const payEl = document.getElementById('pi-dwl-pay-' + d);
    if(payEl) payEl.textContent = (q > 0) ? (Math.round(q * unit)).toLocaleString('ko-KR') + '원' : '';
  });
  sum = Math.round(sum * 10) / 10;
  const sumEl = document.getElementById('pi-daily-worklog-summary');
  if(sumEl) sumEl.textContent = `공수 합계 ${sum} · 노무비 ${Math.round(sum * unit).toLocaleString('ko-KR')}원`;
  const wd = document.getElementById('pi-work-days');
  if(wd) wd.value = sum;
  if(typeof calcPIWorkActual === 'function') calcPIWorkActual();
  // calcPI가 자동산출 패널을 다시 표시하므로 공수 그리드 모드에서는 재숨김
  const panel = document.getElementById('pi-work-auto-panel');
  if(panel) panel.style.display = 'none';
}
function _piDailyWorkLogRender(){
  const sec = document.getElementById('pi-daily-worklog-section');
  const tbody = document.getElementById('pi-daily-worklog-tbody');
  if(!sec || !tbody) return;
  if(!_piDailyWorkLogActive()){ sec.style.display = 'none'; return; }
  const yr = parseInt(document.getElementById('pi-year')?.value) || new Date().getFullYear();
  const mo = parseInt(document.getElementById('pi-month')?.value) || (new Date().getMonth() + 1);
  const lastDay = new Date(yr, mo, 0).getDate();
  const unit = _piDailyWorkLogUnit();
  const unitEl = document.getElementById('pi-daily-worklog-unit');
  if(unitEl) unitEl.textContent = '단가 ' + unit.toLocaleString('ko-KR') + '원';
  // 기존 저장 로그 복원 (수정 모드)
  const logDays = {};
  if(typeof piEditPayrollId !== 'undefined' && piEditPayrollId){
    const p = (allPayrolls || []).find(x => x.id === piEditPayrollId);
    if(p && p.daily_work_log){
      try { const j = JSON.parse(p.daily_work_log); (j.days || []).forEach(x => { logDays[x.d] = x.q; }); } catch(e){}
    }
  }
  const WK = ['일','월','화','수','목','금','토'];
  let html = '';
  for(let d = 1; d <= lastDay; d++){
    const wk = WK[new Date(yr, mo - 1, d).getDay()];
    const q = logDays[d] ?? '';
    html += `<tr>
      <td style="padding:4px 8px;border-bottom:1px solid #f1f5f9;color:#374151;white-space:nowrap;">${d}일 (${wk})</td>
      <td style="padding:4px 8px;border-bottom:1px solid #f1f5f9;"><input type="number" data-pi-dwl="${d}" value="${q}" min="0" max="2" step="0.5" placeholder="0" oninput="_piDailyWorkLogInput()" style="width:64px;padding:4px 6px;border:1px solid #d1d5db;border-radius:5px;font-size:12px;" /></td>
      <td style="padding:4px 8px;border-bottom:1px solid #f1f5f9;color:#2563eb;white-space:nowrap;" id="pi-dwl-pay-${d}">${q ? Math.round(q * unit).toLocaleString('ko-KR') + '원' : ''}</td>
    </tr>`;
  }
  tbody.innerHTML = html;
  sec.style.display = '';
  _piDailyWorkLogInput();
}
function _piDailyWorkLogApply(){
  const active = _piDailyWorkLogActive();
  const sec = document.getElementById('pi-daily-worklog-section');
  const _otAutoRows = document.getElementById('pi-ot-auto-rows');
  const _prHint = document.getElementById('pi-proration-hint');
  if(active){
    // 근로일수 수동 행 · 추가근무 자동 표시 행 · 자동산출 패널 숨김 (공수 그리드로 대체)
    const _wdRow = document.getElementById('pi-work-days')?.closest('.pi-row');
    if(_wdRow) _wdRow.style.display = 'none';
    if(_otAutoRows) _otAutoRows.style.display = 'none';
    if(_prHint) _prHint.style.display = 'none';
    const panel = document.getElementById('pi-work-auto-panel');
    if(panel) panel.style.display = 'none';
    _piDailyWorkLogRender();
  } else if(sec){
    sec.style.display = 'none';
    const _wdRow = document.getElementById('pi-work-days')?.closest('.pi-row');
    if(_wdRow) _wdRow.style.display = '';
    if(_otAutoRows) _otAutoRows.style.display = '';
    if(_prHint && piContract) _prHint.style.display = '';
  }
}

function calcPIWorkActual(){
  const workAutoPanel = document.getElementById('pi-work-auto-panel');
  const simpleWrap    = document.getElementById('pi-ot-pay-simple-wrap');

  // 무계약 인원(대표자·등기임원·특수관계인): 근로실적 미사용 — 단순 재계산만 (2026-09-18)
  if(piContract && piContract.is_virtual){ calcPI(); return; }

  if(!piContract){
    if(workAutoPanel) workAutoPanel.style.display = 'none';
    if(simpleWrap)    simpleWrap.style.display     = '';
    return;
  }

  // ── 근로일수 input.max: 산정기간 기준 소정근로일수로 갱신 (30일 고정이면 30일) ────
  {
    const _wdEl = document.getElementById('pi-work-days');
    if(_wdEl && piContract && typeof _calcPIDefaultWorkDays === 'function'){
      const _yr2 = parseInt(document.getElementById('pi-year')?.value)  || 0;
      const _mo2 = parseInt(document.getElementById('pi-month')?.value) || 0;
      if(_yr2 && _mo2){
        const _res = _calcPIDefaultWorkDays(piContract, _yr2, _mo2);
        if(_res && _res.workDays > 0){
          const _coP2 = (allCompanies||[]).find(c => c.id === (currentGlobalCompanyId || document.getElementById('pi-company')?.value || ''));
          _wdEl.max = (_coP2?.proration_method || '30day_fixed') === '30day_fixed'
            ? Math.max(_res.workDays, 30) : _res.workDays;
        }
      }
    }
  }
  // 총 근로시간 자동계산: 근로일수 변경 시 즉시 반영
  calcPITotalHours();

  // 주휴수당 자동계산 (출근일수 변경 시마다 재계산)
  // ※ 기본급 disp·hidden input·수당 disp·패널 표시·5인 배지는 이어서 호출되는 calcPI()에서 일괄 처리
  calcWeeklyHolidayPay();

  calcPI();
}

// ── 직전 3개월 평균임금(일할) 계산 (경영상 휴업수당 산정용) ──
// 근로기준법 제46조: 평균임금 = (사유 발생일 이전 3개월간 지급된 임금 총액) ÷ (3개월간 총 일수)
// 근로기준법 시행령 제3조: 근속 3개월 미만이면 실제 근속기간 기준으로 산정
function _calcDailyAverageWage(empId, baseYr, baseMo){
  if(!empId || !baseYr || !baseMo) return 0;

  // ── 입사일 조회 ──
  const emp = (allEmployees||[]).find(e => e.id === empId);
  const hireDate = emp?.hire_date || '';

  let totalGross = 0, totalDays = 0;
  for(let i = 1; i <= 3; i++){
    let yr = baseYr, mo = baseMo - i;
    if(mo <= 0){ mo += 12; yr--; }

    const lastDay = new Date(yr, mo, 0).getDate();
    const monthStart = `${yr}-${String(mo).padStart(2,'0')}-01`;
    const monthEnd   = `${yr}-${String(mo).padStart(2,'0')}-${String(lastDay).padStart(2,'0')}`;

    // ── 근속 3개월 미만: 입사일 이전 월은 건너뜀 ──
    if (hireDate && monthEnd < hireDate) continue;

    // ── 입사월이면 입사일부터 말일까지만 일수 산입 ──
    let monthDays = lastDay;
    if (hireDate && hireDate > monthStart && hireDate <= monthEnd) {
      const hireDay = parseInt(hireDate.slice(8, 10)) || 1;
      monthDays = lastDay - hireDay + 1;
    }

    totalDays += monthDays;
    const pays = (allPayrolls||[]).filter(p =>
      p.employee_id === empId && p.pay_year === yr && p.pay_month === mo && !p.is_draft
    );
    pays.forEach(p => { totalGross += (parseFloat(p.gross_pay)||0); });
  }
  if(totalDays <= 0 || totalGross <= 0) return 0;
  return Math.round(totalGross / totalDays);
}

function calcPI(){
  // ── daily(출근일수에 따름) 항목: 근로일수×일일수당 지급액 동기화 (2026-09-18) ──
  _syncPIDailyAmounts();
  // ── 무계약 인원(대표자·등기임원·특수관계인) 전용 단순 계산 (2026-09-18) ──
  // 근로계약이 없으므로 근로실적·근태·주휴수당·연장/야간/휴일 가산을 계산하지 않고,
  // 월 약정임금(직접 입력) + 정기/비정기 지급항목만으로 지급총액·공제를 계산한다.
  if(piContract && piContract.is_virtual){
    _retroHolidayOverpay = 0; _layoffPay = 0; _maternityPay = 0;
    _retroOverpaymentTotal = 0;
    _fullWeekOtP = 0; _fullWeekNightP = 0; _fullWeekHolP = 0;
    _partialOtP = 0; _partialNightP = 0; _partialHolP = 0;
    _piNetNormalDedP = 0;
    _piSatConvertH = 0; _piAttLossWeekdayH = 0;
    _piSatConvertPayOffset = 0; _piSatPremiumLoss = 0;
    _piLegalHolOtP = 0; _piLegalHolNightP = 0;
    // 가산 적용 대상 아님 → 적용기준 배지 숨김 (5인 미만 판별 과정 생략 — 2026-09-18)
    { const _sfBadge = document.getElementById('pi-small-firm-badge'); if(_sfBadge) _sfBadge.style.display = 'none'; }
    const _vBase = gv('pi-monthly-agreed-input');
    setAmountVal('pi-base', _vBase);
    setAmountVal('pi-weekly-hol', 0);
    const _vBaseEl = document.getElementById('pi-base-actual-inline');
    if(_vBaseEl) _vBaseEl.value = won(_vBase);
    // ── 지급총액 자체 합산 (월 약정임금 + 정기/비정기 수당 + 커스텀·기타수당) ──
    const _vCustomOrd = () => { let s = 0; for(let i = 0; i < _piCustomOrdCount; i++) s += gv(`pi-custom-ord-${i}`); return s; };
    const _vCustomFixed = () => { let s = 0; for(let i = 0; i < _piCustomFixedCount; i++){ const el = document.getElementById(`pi-custom-fixed-${i}`); const pt = el?.dataset?.paytype || 'fixed'; if(pt === 'fixed' || pt === 'daily') s += gv(`pi-custom-fixed-${i}`); } return s; };
    const _vEtc = (typeof _sumPIEtcAllowance === 'function') ? _sumPIEtcAllowance('all') : 0;
    const _vGross = gv('pi-base') + gv('pi-site') + gv('pi-remote-area') + gv('pi-position')
      + gv('pi-skill') + gv('pi-license') + gv('pi-transport') + gv('pi-meal') + gv('pi-childcare')
      + gv('pi-research') + gv('pi-fitness') + gv('pi-self-dev') + gv('pi-book') + gv('pi-overseas')
      + gv('pi-annual-pay') + gv('pi-bonus') + gv('pi-performance')
      + gv('pi-communication') + _vCustomOrd() + _vCustomFixed() + _vEtc;
    // ── 보수월액(과세기준) = 지급총액 − 비과세 제외분 (2026-09-18 전면 정리) ──
    const _vTaxCfg = _getPITaxCfg();
    const _vExempt = (id, key) => {
      const amt = gv(id);
      if (_vTaxCfg[`${key}_tax_exempt`] === false) return 0; // 명시적 비과세 해제
      if (key === 'childcare'){
        const _chCnt = Math.max(0, parseInt(document.getElementById('pi-dependents')?.value || '0') || 0);
        return Math.min(amt, 200000 * _chCnt);
      }
      return Math.min(amt, 200000);
    };
    const _vEtcTaxable = (typeof _sumPIEtcAllowance === 'function') ? _sumPIEtcAllowance('taxable') : 0;
    const _vStd = _vGross
      - _vExempt('pi-transport','car')
      - _vExempt('pi-meal','meal')
      - _vExempt('pi-research','research')
      - _vExempt('pi-childcare','childcare')
      - _vExempt('pi-remote-area','remote_area')
      - (_vEtc - _vEtcTaxable); // 기타수당: receipt 제외
    // 확정액 기준: 보수월액 입력란 자체가 없으므로 매번 자동 갱신.
    // 요율 기준: 보수월액 직접 수정 가능 → 사용자 입력값이 있으면 보존 (빈 값일 때만 자동 갱신).
    if(_getPIInsuranceBasis() === 'fixed_amount') setAmountVal('pi-std-pay', _vStd);
    else { const _curStd = gv('pi-std-pay'); if(!_curStd || _curStd === 0) setAmountVal('pi-std-pay', _vStd); }
    if(_getPIInsuranceBasis() === 'fixed_amount') calcPIFixed(_vGross);
    else calcPIDeductions(_vGross);
    return;
  }

  // 주휴수당 자동계산 — 매번 recalc (출근일수·계약 변경 시 반영)
  // ※ calcWeeklyHolidayPay 내부에서 setAmountVal만 호출, calcPI 재진입 없음
  // ※ 근로기준법 제55조: 모든 근로자(일용직 포함) 주 15시간 이상 개근 시 주휴수당 발생
  if(piContract){
    const _holResult = calcWeeklyHolidayPay();
    _retroHolidayOverpay = _holResult ? (_holResult.retroHolidayOverpay || 0) : 0;
  } else {
    _retroHolidayOverpay = 0;
  }

  // 수습 시급: 통상시급 × 수습비율 (2026-09-01 규칙)
  let hw = piContract ? _piProbHourly() : 0;
  const otH=gv('pi-ot-hours'),nightH=gv('pi-night-hours'),holH=gv('pi-hol-hours');

  // ── 5인 미만 사업장 판정 (premium_mode + 전월 근로실적) ────────────────
  const _coId = currentGlobalCompanyId;
  const _yr   = parseInt(document.getElementById('pi-year')?.value)  || 0;
  const _mo   = parseInt(document.getElementById('pi-month')?.value) || 0;
  const _sfInfo = (_coId && _yr && _mo) ? _piGetDecision() : { isSmall:false };
  const _isSmall = _sfInfo.isSmall;

  // ── 법정공휴일(관공서 공휴일) 집합 — 유급 처리 (2026-08-14 규칙) ──
  let _legalHolArr = [];
  if (typeof getKoreanHolidays === 'function') {
    try { _legalHolArr = [...(getKoreanHolidays(_yr) || [])]; } catch(e) { _legalHolArr = []; }
  }
  const _legalHolSet = new Set(_legalHolArr);

  // 연장·야간·휴일: 5인 미만이면 기본급만(×1.0), 5인 이상이면 법정 배율 적용
  // ※ 야간은 기본급과 별도 가산분만 계산 (5인 이상 0.5, 5인 미만 0.0)
  const _addMult = _isSmall
    ? { ot: 1.0, night: 0.0, hol: 1.0, holOt: 1.0 }
    : { ot: 1.5, night: 0.5, hol: 1.5, holOt: 2.0 };
  const _otBase = _piOtBaseRate(hw); // 일용직: 가산 기준 = 일급여 ÷ 일소정근로시간
  const otPay    = Math.round(_otBase * otH    * _addMult.ot);
  const nightPay = Math.round(_otBase * nightH * _addMult.night);
  const _holH8   = Math.min(holH, 8);
  const _holHOvr = Math.max(holH - 8, 0);
  const holPay   = Math.round(_otBase * _holH8 * _addMult.hol + _otBase * _holHOvr * _addMult.holOt);
  _layoffPay = 0;    // 휴업수당 — if(piContract) 블록에서 계산, else 분기에서는 0 유지
  _maternityPay = 0; // 출산휴가 급여 — if(piContract) 블록에서 계산
  _retroOverpaymentTotal = 0; // 과지급 환수액
  _fullWeekOtP = 0; _fullWeekNightP = 0; _fullWeekHolP = 0;   // 전체주 결근 고정OT 차감
  _partialOtP = 0; _partialNightP = 0; _partialHolP = 0;       // 부분주 결근 고정OT 차감
  _piNetNormalDedP = 0;                                         // 평일 기본급 차감 (2026-09-15)
  _piSatConvertH = 0; _piAttLossWeekdayH = 0;                   // 토요일 일반전환
  _piSatConvertPayOffset = 0; _piSatPremiumLoss = 0;
  _piLegalHolOtP = 0; _piLegalHolNightP = 0;                     // 공휴일 고정 연장·야간 차감

  // 5인 미만 안내 배지 업데이트 (calcPIWorkActual 미경유 시에도 반영)
  _updatePISmallFirmBadge(_sfInfo, _yr, _mo);

  // 패널 방식 (piContract 있을 때) vs 단순 표시 (없을 때) 구분
  if(piContract){
    // ── 만근 기준 정보 (수습기간이면 정상 기본급 × 수습비율 — 2026-09-01 규칙) ──
    const _probRatioBase = _piProbRatio();
    let _cBase = parseFloat(piContract.base_salary) || 0;
    if (_probRatioBase < 1) _cBase = Math.round(_cBase * _probRatioBase);
    // 수습기간 전 지급 항목 비율 적용 (멱등)
    _piApplyProbScale();
    const _dpw       = parseFloat(piContract.work_days_per_week) || 5;
    const _hpd       = parseFloat(piContract.work_hours_per_day) || 8;
    const _coForProration = allCompanies.find(c => c.id === _coId);
    const _prorationMethod = _coForProration?.proration_method || '30day_fixed';
    const _monthDays = (() => {
      if (_prorationMethod === '30day_fixed') return 30;
      const _res = _calcPIDefaultWorkDays(piContract, _yr, _mo);
      return (_res && _res.workDays > 0) ? _res.workDays : Math.round(_dpw * 4.345);
    })();
    const _monthStdHours = _monthDays * _hpd;
    // 만근 기준 표시
    const _fullDaysEl  = document.getElementById('pi-full-work-days-disp');
    const _fullHrsEl   = document.getElementById('pi-full-work-hours-disp');
    const _baseFullEl  = document.getElementById('pi-base-full-disp');
    if (_fullDaysEl) _fullDaysEl.textContent = _monthDays;
    if (_fullHrsEl)  _fullHrsEl.textContent  = _monthStdHours;
    if (_baseFullEl) _baseFullEl.value = won(_cBase);
    setAmountVal('pi-base', _cBase); // hidden input: 만근 기준 우선 설정

    // ── 실제 근로일수 기반 일할 계산 ──
    const _workDays = parseFloat(document.getElementById('pi-work-days')?.value) || 0;
    const _isDaily  = piContract.contract_type === CONTRACT_TYPE.DAILY;
    let _actualBase = _cBase;
    const _baseActualEl = document.getElementById('pi-base-actual-disp');
    if (_isDaily && _workDays > 0) {
      const _dWage = parseFloat(piContract.daily_wage) || _cBase;
      _actualBase = Math.round(_dWage * _workDays);
    } else if (!_isDaily && _workDays > 0 && _monthDays > 0) {
      if (_prorationMethod === '30day_fixed') {
        // 30일 고정 기준: 만근이면 전액, 결근 시에만 1일당 1/30 차감
        const _fullWdRes = _calcPIDefaultWorkDays(piContract, _yr, _mo);
        const _fullWd    = (_fullWdRes && _fullWdRes.workDays > 0) ? _fullWdRes.workDays : 0;
        if (!_fullWd || _workDays >= _fullWd) {
          _actualBase = _cBase; // 만근 → 월급 전액
        } else if (_fullWdRes.mode === 'full') {
          // 30일 고정: 30일을 만근으로 보고 전액 지급 — 결근·지각·조퇴는 미근로시간(시간 단위) 차감으로 처리 (2026-09-17)
          _actualBase = _cBase;
        } else {
          // 입사월·퇴사월 등 부분월 → 근무일수/30 비율 일할
          _actualBase = Math.max(0, Math.round(_cBase * _workDays / 30));
        }
      } else {
        // 소정근로일수 기준 일할 (working_days)
        _actualBase = Math.round(_cBase / _monthDays * _workDays);
      }
    }
    if (_baseActualEl) _baseActualEl.value = won(_actualBase);
    // 총 근로시간 아래 실제 지급 기본급 동기화 (readonly — 2026-09-17)
    const _baseActualInline = document.getElementById('pi-base-actual-inline');
    if (_baseActualInline) _baseActualInline.value = won(_actualBase);
    setAmountVal('pi-base', _actualBase); // hidden input: 실제 지급 기준

    // ── 결근·지각·조퇴 차감 (무급만) ──
    // 결근 데이터에서 무급 유형만 추출하여 차감시간·금액 계산
    const _attDedMain = document.getElementById('pi-attendance-deduction-main');
    const _dedHoursEl = document.getElementById('pi-ded-hours-disp');
    let _totalDedHours = 0, _totalDedBasePay = 0;
    const _FULL_DEDUCT_TYPES_V2 = new Set(['unauthorized', 'sick_unpaid', 'menstrual', 'family_care']);
    try {
      const _absData = JSON.parse(document.getElementById('pi-absent-data')?.value || '[]');
      _absData.forEach(d => {
        if (!_FULL_DEDUCT_TYPES_V2.has(d.type || 'unauthorized')) return;
        let expanded = (typeof _atlExpandDateRange === 'function')
          ? _atlExpandDateRange(d.date, d.dateTo || '') : [d.date];
        // 주말 결근은 휴일 고정수당 차감(_fullWeekHolP)으로 별도 처리 → 기본급 차감에서 제외 (2026-09-15)
        expanded = expanded.filter(dt => {
          const _dow = new Date(dt + 'T00:00:00').getDay();
          return _dow !== 0 && _dow !== 6;
        });
        const days = expanded.length;
        _totalDedHours += days * _hpd;
        _totalDedBasePay += Math.round(days * _hpd * hw);
      });
    } catch(e) {}
    // 지각·조퇴 시간 추가
    const _lateHrs = (typeof _getPILateHours === 'function') ? _getPILateHours() : 0;
    const _earlyHrs = (typeof _getPIEarlyLeaveHours === 'function') ? _getPIEarlyLeaveHours() : 0;
    _totalDedHours += _lateHrs + _earlyHrs;
    _totalDedBasePay += Math.round((_lateHrs + _earlyHrs) * hw);

    // 차감 표시
    if (_attDedMain) _attDedMain.style.display = (_totalDedHours > 0 || _totalDedBasePay > 0) ? '' : 'none';
    if (_dedHoursEl) _dedHoursEl.value = _totalDedHours > 0 ? `-${_totalDedHours.toFixed(1)}h` : '0h';
    // 기본급 차감액은 기존 _dedDisp 로직에서 업데이트 (아래 _absentPayTotal 사용)

    // 결근 데이터 수집 (주휴 차감 계산용 — 모든 유형 포함)
    let _absentDatesSet = new Set();
    let _allAbsentDatesSet = new Set(); // 보호휴직 포함 전체 결근일 (주휴 주단위 판정용)
    const _ALL_ABSENT_TYPES = new Set([..._FULL_DEDUCT_TYPES_V2, 'industrial', 'childcare_leave', 'maternity_paid', 'maternity_unpaid', 'paternity_paid']);
    try {
      const _absData = JSON.parse(document.getElementById('pi-absent-data')?.value || '[]');
      _absData.forEach(d => {
        const isFullDeduct = _FULL_DEDUCT_TYPES_V2.has(d.type || 'unauthorized');
        const isAnyAbsent = _ALL_ABSENT_TYPES.has(d.type || 'unauthorized');
        if (!isAnyAbsent) return;
        const expanded = (typeof _atlExpandDateRange === 'function')
          ? _atlExpandDateRange(d.date, d.dateTo || '') : [d.date];
        expanded.forEach(dt => {
          if (_legalHolSet.has(dt)) return; // 공휴일 결근 → 유급(차감 보호)
          if (isFullDeduct) _absentDatesSet.add(dt);
          _allAbsentDatesSet.add(dt);
        });
      });
    } catch(e) {}
    try {
      const _retroAbs = JSON.parse(document.getElementById('pi-retro-absent-data')?.value || '[]');
      _retroAbs.forEach(d => {
        const isFullDeduct = _FULL_DEDUCT_TYPES_V2.has(d.type || 'unauthorized');
        const isAnyAbsent = _ALL_ABSENT_TYPES.has(d.type || 'unauthorized');
        if (!isAnyAbsent) return;
        const expanded = (typeof _atlExpandDateRange === 'function')
          ? _atlExpandDateRange(d.date, d.dateTo || '') : [d.date];
        expanded.forEach(dt => {
          if (_legalHolSet.has(dt)) return; // 공휴일 결근 → 유급(차감 보호)
          if (isFullDeduct) _absentDatesSet.add(dt);
          _allAbsentDatesSet.add(dt);
        });
      });
    } catch(e) {}

    // ── 주휴수당: 만근 vs 실제 ──
    const _weeklyHolFullEl = document.getElementById('pi-weekly-hol-full-disp');
    const _weeklyHolActualEl = document.getElementById('pi-weekly-hol-actual-disp');
    const _weeklyHolDedRow = document.getElementById('pi-weekly-hol-deduction-row');
    const _weeklyHolDedDisp = document.getElementById('pi-weekly-hol-deduction-disp');
    const _weeklyHolVal = gv('pi-weekly-hol');
    if (_weeklyHolFullEl) _weeklyHolFullEl.value = won(_weeklyHolVal);
    // 주휴 차감: 주 단위로 판정 (한 주의 모든 근로일이 결근이면 해당 주 주휴 미발생)
    let _holDeduction = 0;
    if (_allAbsentDatesSet.size > 0 && _weeklyHolVal > 0) {
      const _monthlyWeeks = 365 / 12 / 7;
      const _weeklyHolPerWeek = Math.round(_weeklyHolVal / _monthlyWeeks);
      // 월에 포함된 주(week) 단위로 분석
      const _ppStart = document.getElementById('pi-pay-period-start')?.value
        || `${_yr}-${String(_mo).padStart(2,'0')}-01`;
      const _ppEnd = document.getElementById('pi-pay-period-end')?.value
        || `${_yr}-${String(_mo).padStart(2,'0')}-${String(new Date(_yr,_mo,0).getDate()).padStart(2,'0')}`;
      // 주 단위 순회 (월요일~일요일 기준)
      const _startDate = new Date(_ppStart);
      const _endDate = new Date(_ppEnd);
      // 시작일의 주 월요일로 이동
      const _weekStart = new Date(_startDate);
      _weekStart.setDate(_weekStart.getDate() - ((_weekStart.getDay() + 6) % 7));
      let _missedWeeks = 0;
      for (let _ws = new Date(_weekStart); _ws <= _endDate; _ws.setDate(_ws.getDate() + 7)) {
        const _we = new Date(_ws); _we.setDate(_we.getDate() + 6);
        let _weekWorkDays = 0, _weekAbsentDays = 0;
        for (let _d = new Date(Math.max(_ws, _startDate)); _d <= new Date(Math.min(_we, _endDate)); _d.setDate(_d.getDate() + 1)) {
          const _ds = fmtLocalDate(_d);
          const _dow = _d.getDay();
          if (_dow === 0 || _dow === 6) continue; // 주말 제외
          _weekWorkDays++;
          if (_allAbsentDatesSet.has(_ds)) _weekAbsentDays++;
        }
        // 해당 주에 근로일이 있고, 모든 근로일이 결근이면 → 주휴 미발생
        if (_weekWorkDays > 0 && _weekAbsentDays >= _weekWorkDays) {
          _missedWeeks++;
        }
      }
      _holDeduction = Math.min(_weeklyHolVal, _weeklyHolPerWeek * _missedWeeks);
    }
    const _actualHol = Math.max(0, _weeklyHolVal - _holDeduction);
    if (_weeklyHolActualEl) _weeklyHolActualEl.value = won(_actualHol);
    if (_weeklyHolDedRow) _weeklyHolDedRow.style.display = _holDeduction > 0 ? '' : 'none';
    if (_weeklyHolDedDisp) _weeklyHolDedDisp.value = _holDeduction > 0 ? `-${won(_holDeduction)}` : '0원';

    // ── 자동산출 패널 내부 disp 요소 업데이트 ──
    const _fixedCalc2 = _getPIFixedHours();
    // 수습 시급: 통상시급 × 수습비율 (2026-09-01 규칙)
    let _hw2 = piContract ? _piProbHourly() : 0;
    const _hpd2 = piContract ? (piContract.work_hours_per_day || 8) : 8;

    // ── 주중(평일) 미근로 시간 누적: 결근·지각·조퇴 — 토요일 스케줄 유무와 무관하게 집계 (2026-09-18) ──
    _piSatConvertH = 0; _piAttLossWeekdayH = 0;
    const _elH0 = (typeof _getPIEarlyLeaveHours === 'function') ? _getPIEarlyLeaveHours() : 0;
    const _lateH0 = (typeof _getPILateHours === 'function') ? _getPILateHours() : 0;
    const _ppStart2 = document.getElementById('pi-pay-period-start')?.value
      || `${_yr}-${String(_mo).padStart(2,'0')}-01`;
    const _ppEnd2 = document.getElementById('pi-pay-period-end')?.value
      || `${_yr}-${String(_mo).padStart(2,'0')}-${String(new Date(_yr,_mo,0).getDate()).padStart(2,'0')}`;
    const _wStart2 = new Date(_ppStart2); _wStart2.setDate(_wStart2.getDate() - ((_wStart2.getDay()+6)%7));
    const _endD2 = new Date(_ppEnd2);
    // 토요일 일반전환 (주중 40h 미달 시 — 2026-08-14 규칙): 토요일 고정휴일근로가 있는 스케줄에서만
    const _hasSatHol = !!(_fixedCalc2 && (_fixedCalc2.satHolHoursW || 0) > 0 && piContract?.schedule_json);
    const _satHolWk = _hasSatHol ? _fixedCalc2.satHolHoursW : 0;
    for (let _ws2 = new Date(_wStart2); _ws2 <= _endD2; _ws2.setDate(_ws2.getDate() + 7)) {
      const _we2 = new Date(_ws2); _we2.setDate(_we2.getDate() + 6);
      let _wLoss = 0;
      for (let _d2 = new Date(Math.max(_ws2, new Date(_ppStart2))); _d2 <= new Date(Math.min(_we2, _endD2)); _d2.setDate(_d2.getDate() + 1)) {
        const _dow2 = _d2.getDay();
        if (_dow2 === 0 || _dow2 === 6) continue;
        if (_absentDatesSet.has(fmtLocalDate(_d2))) _wLoss += _hpd2;
      }
      _piAttLossWeekdayH += _wLoss;
      // 해당 주 토요일이 급여기간 내이고, 그 토요일에 결근이 없어야 전환 인정
      if(_hasSatHol){
        const _satD = new Date(_ws2); _satD.setDate(_ws2.getDate() + 5);
        const _satStr = fmtLocalDate(_satD);
        if (_satStr >= _ppStart2 && _satStr <= _ppEnd2 && !_allAbsentDatesSet.has(_satStr)) {
          _piSatConvertH += Math.min(_satHolWk, _wLoss);
        }
      }
    }
    // 조퇴·지각 시간도 주중 미근로로 집계 (전환 대상은 토요일 스케줄 있을 때만)
    const _elLateTotal = _elH0 + _lateH0;
    _piAttLossWeekdayH += _elLateTotal;
    if(_hasSatHol){
      _piSatConvertH += Math.min(_satHolWk, _elLateTotal);
      _piSatConvertH = Math.round(_piSatConvertH * 10) / 10;
    }
    _piSatConvertPayOffset = Math.round(_piSatConvertH * _hw2);     // 차감 행 충당 상쇄용 (×1.0)
    _piSatPremiumLoss = Math.round(_piSatConvertH * _hw2 * (_sfInfo.isSmall ? 0 : 0.5)); // 휴일 가산분(0.5) 제거
    // ※ 기본급 가산은 하지 않음: 차감 행에서 이미 충당분을 상쇄하므로 기본급 가산 시 이중 반영됨 (2026-09-18)

    // ── 고정 근로 (근무시간표 기준) ──
    const _updateFixedRow = (rowId, hoursId, payId, formulaId, hours, pay, formulaText) => {
      const row = document.getElementById(rowId);
      const hEl = document.getElementById(hoursId);
      const pEl = document.getElementById(payId);
      const fEl = document.getElementById(formulaId);
      if (row) row.style.display = (hours > 0 || pay > 0) ? '' : 'none';
      if (hEl) hEl.value = `${hours.toFixed(1)}h`;
      if (pEl) pEl.value = won(pay);
      if (fEl) fEl.textContent = formulaText || '';
    };
    
    const _m = _sfInfo.isSmall ? {ot:1,night:0,hol:1,holOt:1} : {ot:1.5,night:0.5,hol:1.5,holOt:2};
    const fmtH2 = h => Number.isInteger(h) ? h : h.toFixed(1);
    
    _updateFixedRow('pi-fixed-ot-row',    'pi-fixed-ot-hours-disp',    'pi-fixed-ot-pay-disp',    'pi-fixed-ot-formula',
      _fixedCalc2.otHours, _fixedCalc2.otPay,
      _fixedCalc2.otHours > 0 ? '↳ 평일연장 ' + fmtH2(_fixedCalc2.otHours) + 'h × ' + _m.ot + '배' : '');
    _updateFixedRow('pi-fixed-night-row', 'pi-fixed-night-hours-disp', 'pi-fixed-night-pay-disp', 'pi-fixed-night-formula',
      _fixedCalc2.nightHours, _fixedCalc2.nightPay,
      _fixedCalc2.nightHours > 0 ? '↳ 평일야간 ' + fmtH2(_fixedCalc2.nightHours) + 'h × ' + _m.night + '배' : '');
    _updateFixedRow('pi-fixed-hol-row',   'pi-fixed-hol-hours-disp',   'pi-fixed-hol-pay-disp',   'pi-fixed-hol-formula',
      _fixedCalc2.holHours, _fixedCalc2.holPay,
      _fixedCalc2.holHours > 0
        ? '↳ 휴일 ' + fmtH2(_fixedCalc2.holHours) + 'h (≤8h×' + _m.hol + '배, >8h×' + _m.holOt + '배'
          + (_fixedCalc2.nightSunHours > 0 ? ' + 휴일야간 ' + fmtH2(_fixedCalc2.nightSunHours) + 'h×' + _m.night + '배' : '') + ')'
        : '');

    // ── 추가 근로 (실적 입력) ──
    const _updateAddRow = (hoursId, payId, formulaId, hours, pay, formulaText) => {
      const hEl = document.getElementById(hoursId);
      const pEl = document.getElementById(payId);
      const fEl = document.getElementById(formulaId);
      if (hEl) hEl.value = `${hours.toFixed(1)}h`;
      if (pEl) pEl.value = won(pay);
      if (fEl) fEl.textContent = formulaText || '';
    };
    const _mAdd = _sfInfo.isSmall ? {ot:1,night:0,hol:1,holOt:1} : {ot:1.5,night:0.5,hol:1.5,holOt:2};
    _updateAddRow('pi-ot-hours-disp',    'pi-ot-pay-disp',    'pi-ot-formula',    otH,    otPay,    otH > 0 ? '↳ 추가연장 ' + otH.toFixed(1) + 'h × ' + _mAdd.ot + '배' : '');
    _updateAddRow('pi-night-hours-disp', 'pi-night-pay-disp', 'pi-night-formula', nightH, nightPay, nightH > 0 ? '↳ 추가야간 ' + nightH.toFixed(1) + 'h × ' + _mAdd.night + '배' : '');
    _updateAddRow('pi-hol-hours-disp',   'pi-hol-pay-disp',   'pi-hol-formula',   holH,   holPay,   holH > 0 ? '↳ 추가휴일 ' + holH.toFixed(1) + 'h (≤8h×' + _mAdd.hol + '배, >8h×' + _mAdd.holOt + '배)' : '');
    // 이전 disp 요소도 하위호환 유지 (기존 JS 참조)
    const dOt2 = document.getElementById('pi-ot-pay-disp');
    const dNight2 = document.getElementById('pi-night-pay-disp');
    const dHol2 = document.getElementById('pi-hol-pay-disp');
    if(dOt2)    dOt2.value    = won(otPay);
    if(dNight2) dNight2.value = won(nightPay);
    if(dHol2)   dHol2.value   = won(holPay);

    // ── [A1] 근태 차감: 고정 OT·야간·휴일 — 주 단위 전체/부분 결근 구분 ──
    // · 주 전체 결근: 체크박스 무관하게 항상 차감 (법적 당위)
    // · 주 부분 결근: 취업규칙 체크 시에만 차감
    // · 휴일(주말) 결근: 항상 차감 (휴일근로 미이행)
    let _dedOtHours = 0, _dedNightHours = 0, _dedHolHours = 0;
    let _dedOtPay = 0, _dedNightPay = 0, _dedHolPay = 0;
    // 주 전체 결근으로 인한 차감 (항상 적용) — 모듈 변수에 할당
    _fullWeekOtP = 0, _fullWeekNightP = 0, _fullWeekHolP = 0;
    let _fullWeekOtH = 0, _fullWeekNightH = 0, _fullWeekHolH = 0;
    // 주 부분 결근으로 인한 차감 (체크박스 적용) — 모듈 변수에 할당
    _partialOtP = 0, _partialNightP = 0, _partialHolP = 0;
    let _partialOtH = 0, _partialNightH = 0, _partialHolH = 0;
    // 휴일(주말) 결근 차감 — 항상 적용
    let _dedHol8H = 0, _dedHolOvrH = 0, _dedHolNightH = 0;
    const _hpdForDed = parseFloat(piContract?.work_hours_per_day) || 8;
    if (_fixedCalc2.otHours > 0 || _fixedCalc2.nightHours > 0 || _fixedCalc2.holHours > 0) {
      if (_allAbsentDatesSet.size > 0 && piContract?.schedule_json) {
        let sched;
        try { sched = typeof piContract.schedule_json === 'string' ? JSON.parse(piContract.schedule_json) : piContract.schedule_json; } catch(e) { sched = null; }
        if (Array.isArray(sched)) {
          const dayMap = ['sun','mon','tue','wed','thu','fri','sat'];
          // 주 단위 순회 (월요일 기준)
          const _ppStart = document.getElementById('pi-pay-period-start')?.value
            || `${_yr}-${String(_mo).padStart(2,'0')}-01`;
          const _ppEnd = document.getElementById('pi-pay-period-end')?.value
            || `${_yr}-${String(_mo).padStart(2,'0')}-${String(new Date(_yr,_mo,0).getDate()).padStart(2,'0')}`;
          const _startD = new Date(_ppStart); _startD.setDate(_startD.getDate() - ((_startD.getDay()+6)%7));
          const _endD = new Date(_ppEnd);
          for (let _ws = new Date(_startD); _ws <= _endD; _ws.setDate(_ws.getDate() + 7)) {
            const _we = new Date(_ws); _we.setDate(_we.getDate() + 6);
            let _wWorkDays = 0, _wAbsentDays = 0;
            let _wOtH = 0, _wNightH = 0, _wHolH = 0;  // 평일 차감 누적
            const _wkndAbsent = new Set();             // 주말 결근 요일 (치환 재계산 대상)
            for (let _d = new Date(Math.max(_ws, new Date(_ppStart))); _d <= new Date(Math.min(_we, _endD)); _d.setDate(_d.getDate() + 1)) {
              const _ds = fmtLocalDate(_d);
              const _dow = _d.getDay();
              const isWeekend = _dow === 0 || _dow === 6;
              const dayKey = dayMap[_dow];
              const daySched = sched.find(s => s.day === dayKey && (s.active === true || s.active === 1));
              if (!daySched) continue;
              const _dh = typeof _calcDayFixedHours === 'function'
                ? _calcDayFixedHours(daySched, _hpdForDed) : { otH:0, nightH:0, holH8:0, holHOvr:0 };

              if (isWeekend) {
                // ── 휴일(주말) 결근: 주 단위 치환 재계산 대상 수집 ──
                if (_allAbsentDatesSet.has(_ds)) _wkndAbsent.add(dayKey);
              } else {
                // ── 평일 결근: 주 단위 판정 ──
                _wWorkDays++;
                _wOtH    += _dh.otH;
                _wNightH += _dh.nightH;
                if (_allAbsentDatesSet.has(_ds)) {
                  _wAbsentDays++;
                  _wHolH += _dh.otH;     // 평일 결근 시 OT 시간 누적
                }
              }
            }
            // 주말 결근 → 해당 주 스케줄 치환 재계산으로 휴일 차감 산출
            // (토요일 40h 충당 반영: 충당분은 일반근로로 기본급 일할에서 차감되고, 휴일 잔여분만 여기서 차감)
            if (_wkndAbsent.size > 0 && typeof _calcFixedHoursFromSchedule === 'function') {
              const _modSched = sched.map(s => (_wkndAbsent.has(s.day) && (s.active === true || s.active === 1)) ? { ...s, active:false } : s);
              const _holR = _calcFixedHoursFromSchedule(JSON.stringify(_modSched), _hw2, piContract.company_id);
              const _WK = (typeof WEEK_TO_MONTH !== 'undefined') ? WEEK_TO_MONTH : 365/12/7;
              _dedHol8H    += Math.max(0, Math.round(((_fixedCalc2.holHours - _fixedCalc2.holOtHours) - (_holR.holHours - _holR.holOtHours)) / _WK * 10) / 10);
              _dedHolOvrH  += Math.max(0, Math.round((_fixedCalc2.holOtHours - _holR.holOtHours) / _WK * 10) / 10);
              _dedHolNightH+= Math.max(0, Math.round((_fixedCalc2.nightSunHours - _holR.nightSunHours) / _WK * 10) / 10);
            }
            // 평일 주 단위 판정
            if (_wWorkDays > 0 && _wAbsentDays > 0) {
              if (_wAbsentDays >= _wWorkDays) {
                _fullWeekOtH += _wOtH; _fullWeekNightH += _wNightH;
              } else {
                _partialOtH += _wOtH; _partialNightH += _wNightH;
              }
            }
          }
          // ── 차감 금액 계산 (5인 미만/이상 할증률 반영) ──
          const _dedM = _sfInfo.isSmall
            ? { ot: 1.0, night: 0.0, hol: 1.0, holOt: 1.0 }
            : { ot: 1.5, night: 0.5, hol: 1.5, holOt: 2.0 };
          _fullWeekOtP    = Math.round(_fullWeekOtH    * _hw2 * _dedM.ot);
          _fullWeekNightP = Math.round(_fullWeekNightH * _hw2 * _dedM.night);
          _partialOtP     = Math.round(_partialOtH     * _hw2 * _dedM.ot);
          _partialNightP  = Math.round(_partialNightH  * _hw2 * _dedM.night);
          _fullWeekHolP   = Math.round(_dedHol8H * _hw2 * _dedM.hol + _dedHolOvrH * _hw2 * _dedM.holOt + _dedHolNightH * _hw2 * _dedM.night);
          _partialHolP    = 0;
          // 합산 (휴일연장·휴일야간 모두 휴일근로 차감으로 합산 — 2026-08-14 규칙)
          _dedOtHours   = _fullWeekOtH   + _partialOtH;
          _dedNightHours = _fullWeekNightH + _partialNightH;
          _dedHolHours   = _dedHol8H + _dedHolOvrH + _dedHolNightH;
          _fullWeekHolH  = _dedHolHours;
          _dedOtPay     = _fullWeekOtP    + _partialOtP;
          _dedNightPay  = _fullWeekNightP + _partialNightP;
          _dedHolPay    = _fullWeekHolP;
        }
      }
    }
    // ── 근태 차감 섹션 업데이트 ──
    // 전체 주 결근 → 항상 표시·적용 / 부분 주 결근 → 취업규칙 체크 시에만
    const _attDedSection = document.getElementById('pi-attendance-deduction-section');
    const _showDedRow = (rowId, hoursId, payId, formulaId, hours, pay, formulaText) => {
      const row = document.getElementById(rowId);
      const hEl = document.getElementById(hoursId);
      const pEl = document.getElementById(payId);
      const fEl = document.getElementById(formulaId);
      if (row) row.style.display = (hours > 0) ? '' : 'none';
      if (hEl) hEl.value = hours > 0 ? `-${hours.toFixed(1)}h` : '0h';
      if (pEl) pEl.value = hours > 0 ? `-${won(pay)}` : '0원';
      if (fEl) fEl.textContent = formulaText || '';
      return hours > 0;
    };
    const _mDed = _sfInfo.isSmall ? {ot:1,night:0,hol:1} : {ot:1.5,night:0.5,hol:1.5};
    // 전체 주 차감: 항상 표시
    const _hasFullOt    = _showDedRow('pi-ded-ot-row',    'pi-ded-ot-hours-disp',    'pi-ded-ot-pay-disp',    'pi-ded-ot-formula',    _fullWeekOtH,    _fullWeekOtP,       _fullWeekOtH > 0 ? '↳ 차감연장 -' + _fullWeekOtH.toFixed(1) + 'h × ' + _mDed.ot + '배' : '');
    const _hasFullNight = _showDedRow('pi-ded-night-row', 'pi-ded-night-hours-disp', 'pi-ded-night-pay-disp', 'pi-ded-night-formula', _fullWeekNightH, _fullWeekNightP, _fullWeekNightH > 0 ? '↳ 차감야간 -' + _fullWeekNightH.toFixed(1) + 'h × ' + _mDed.night + '배' : '');
    const _hasFullHol   = _showDedRow('pi-ded-hol-row',   'pi-ded-hol-hours-disp',   'pi-ded-hol-pay-disp',   'pi-ded-hol-formula',   _fullWeekHolH,   _fullWeekHolP,   _fullWeekHolH > 0 ? '↳ 차감휴일 -' + _fullWeekHolH.toFixed(1) + 'h (휴일·휴일연장·휴일야간 합산)' : '');
    // 부분 주 차감: 항상 합산하여 표시 (체크박스 제거 — 2026-09-17)
    if (_partialOtH > 0 || _partialNightH > 0 || _partialHolH > 0) {
      const _totOtH = _fullWeekOtH + _partialOtH, _totOtP = _fullWeekOtP + _partialOtP;
      const _totNightH = _fullWeekNightH + _partialNightH, _totNightP = _fullWeekNightP + _partialNightP;
      const _totHolH = _fullWeekHolH + _partialHolH, _totHolP = _fullWeekHolP + _partialHolP;
      _showDedRow('pi-ded-ot-row',    'pi-ded-ot-hours-disp',    'pi-ded-ot-pay-disp',    'pi-ded-ot-formula',    _totOtH,    _totOtP,    _totOtH > 0 ? '↳ 차감연장 -' + _totOtH.toFixed(1) + 'h × ' + _mDed.ot + '배' : '');
      _showDedRow('pi-ded-night-row', 'pi-ded-night-hours-disp', 'pi-ded-night-pay-disp', 'pi-ded-night-formula', _totNightH, _totNightP, _totNightH > 0 ? '↳ 차감야간 -' + _totNightH.toFixed(1) + 'h × ' + _mDed.night + '배' : '');
      _showDedRow('pi-ded-hol-row',   'pi-ded-hol-hours-disp',   'pi-ded-hol-pay-disp',   'pi-ded-hol-formula',   _totHolH,   _totHolP,   _totHolH > 0 ? '↳ 차감휴일 -' + _totHolH.toFixed(1) + 'h × ' + _mDed.hol + '배' : '');
    }
    if (_attDedSection) {
      _attDedSection.style.display = (_hasFullOt||_hasFullNight||_hasFullHol||_partialOtH>0||_partialNightH>0||_partialHolH>0) ? '' : 'none';
    }

    // ── 결근·조퇴·지각 차감 (layoff_leave 제외) ──
    // ※ 휴업휴직(layoff_leave)은 회사 귀책 휴업 → 차감이 아닌 휴업수당 지급 대상
    const _dedRow   = document.getElementById('pi-deduction-row');
    const _dedDisp  = document.getElementById('pi-deduction-disp');
    const _dedLabel = document.getElementById('pi-deduction-label');
    const _dedDetail = document.getElementById('pi-deduction-detail');

    // ── pi-absent-data 파싱하여 유형별 분리 ──
    let _absentDataAll = [];
    const _absDataEl = document.getElementById('pi-absent-data');
    try { _absentDataAll = JSON.parse(_absDataEl?.value || '[]'); } catch(e) { _absentDataAll = []; }

    // 소급 근태 데이터도 결근 차감에 포함 (산정기간 이전 근태)
    const _retroAbsDataEl = document.getElementById('pi-retro-absent-data');
    let _retroAbsData = [];
    try { _retroAbsData = JSON.parse(_retroAbsDataEl?.value || '[]'); } catch(e) { _retroAbsData = []; }
    // 소급 데이터는 전액 공제 대상으로 통합 (이미 이전 기간에 지급된 급여에서 누락된 차감)
    _absentDataAll = _absentDataAll.concat(_retroAbsData);

    // 결근(무단+병가+산재 등) vs 휴업휴직 분리
    const _layoffEntries  = _absentDataAll.filter(d => d.type === 'layoff_leave');
    const _nonLayoffAbsent = _absentDataAll.filter(d => d.type !== 'layoff_leave');

    // 휴업휴직 일수 계산 (dateTo 범위 확장)
    let _layoffDays = 0;
    _layoffEntries.forEach(d => {
      const expanded = (typeof _atlExpandDateRange === 'function')
        ? _atlExpandDateRange(d.date, d.dateTo || '')
        : [d.date];
      _layoffDays += expanded.length;
    });

    // ── 결근 유형별 차등 공제 ──
    // 무단·무급병가·생리·가족돌봄: 100% 공제
    // 유급병가(sick_paid): (100 - rate)% 공제 (회사 내규 반영)
    // 산재·육아휴직·출산·배우자출산: 공제 제외 (국가/공단 직접 지급)
    const _FULL_DEDUCT_TYPES = new Set(['unauthorized', 'sick_unpaid', 'menstrual', 'family_care']);
    const _ZERO_DEDUCT_TYPES = new Set(['industrial', 'childcare_leave', 'maternity_paid', 'maternity_unpaid', 'paternity_paid']);
    
    let _absentPayTotal = 0;
    let _absentLabelParts = [];
    _nonLayoffAbsent.forEach(d => {
      let expanded = (typeof _atlExpandDateRange === 'function')
        ? _atlExpandDateRange(d.date, d.dateTo || '')
        : [d.date];
      expanded = expanded.filter(dt => {
        if (_legalHolSet.has(dt)) return false; // 공휴일 → 유급(차감 보호)
        const _dow = new Date(dt + 'T00:00:00').getDay();
        return _dow !== 0 && _dow !== 6; // 주말 결근 → 휴일 고정수당 차감(_fullWeekHolP)으로 별도 처리 (2026-09-15)
      });
      const days = expanded.length;
      const typ = d.type || 'unauthorized';
      if (days === 0) return;
      
      if (_ZERO_DEDUCT_TYPES.has(typ)) {
        const _zlbl = typ === 'industrial' ? '산재' : typ === 'childcare_leave' ? '육아휴직' : typ === 'maternity_paid' ? '출산휴가' : typ === 'maternity_unpaid' ? '출산(무급)' : typ === 'paternity_paid' ? '배우자출산' : typ;
        if (days > 0) {
          const _src = typ === 'industrial' ? '근로복지공단' : '고용보험';
          if (typ === 'maternity_paid' && d.dayNumber) {
            _absentLabelParts.push(`${_zlbl} ${days}일 (${d.dayNumber}~${d.dayNumber + days - 1}일차, ${_src})`);
          } else {
            _absentLabelParts.push(`${_zlbl} ${days}일 (${_src})`);
          }
        }
        return;
      }
      
      if (typ === 'sick_paid') {
        const rate = parseFloat(d.rate) || 0;
        const deductRate = Math.max(0, 100 - rate) / 100;
        const pay = Math.round(days * _hpd2 * _hw2 * deductRate);
        _absentPayTotal += pay;
        if (days > 0) _absentLabelParts.push(`유급병가 ${days}일(${rate}%)`);
      } else if (_FULL_DEDUCT_TYPES.has(typ)) {
        _absentPayTotal += Math.round(days * _hpd2 * _hw2);
        const lbl = typ === 'sick_unpaid' ? '무급병가' : typ === 'menstrual' ? '생리휴가' : typ === 'family_care' ? '가족돌봄' : '결근';
        if (days > 0) _absentLabelParts.push(`${lbl} ${days}일`);
      } else {
        _absentPayTotal += Math.round(days * _hpd2 * _hw2);
        if (days > 0) _absentLabelParts.push(`결근 ${days}일`);
      }
    });
    
    const _elHours    = (typeof _getPIEarlyLeaveHours === 'function') ? _getPIEarlyLeaveHours() : 0;
    const _lateHours  = (typeof _getPILateHours === 'function') ? _getPILateHours() : 0;
    const _elPay     = _elHours * _hw2;
    const _latePay   = _lateHours * _hw2;

    // ── 토요일 일반전환 반영 (주중 40h 미달 — 2026-08-14 규칙, 위에서 계산됨) ──
    const _satConvertH = _piSatConvertH;
    const _satConvertPayOffset = _piSatConvertPayOffset;
    const _satPremiumLoss = _piSatPremiumLoss;

    // 고정 휴일근로 row 재조정 (전환 반영)
    if (_satConvertH > 0 && _fixedCalc2) {
      const _adjHolH = Math.max(0, Math.round((_fixedCalc2.holHours - _satConvertH) * 10) / 10);
      const _adjHolPay = Math.max(0, _fixedCalc2.holPay - _satPremiumLoss);
      _updateFixedRow('pi-fixed-hol-row', 'pi-fixed-hol-hours-disp', 'pi-fixed-hol-pay-disp', 'pi-fixed-hol-formula',
        _adjHolH, _adjHolPay,
        (_adjHolH > 0
          ? '↳ 휴일 ' + fmtH2(_adjHolH) + 'h (≤8h×' + _m.hol + '배, >8h×' + _m.holOt + '배'
            + (_fixedCalc2.nightSunHours > 0 ? ' + 휴일야간 ' + fmtH2(_fixedCalc2.nightSunHours) + 'h×' + _m.night + '배' : '') + ')'
          : '')
        + (_satConvertH > 0 ? ' · 토요일 ' + fmtH2(_satConvertH) + 'h 주중40h충당(×1.0)' : ''));
    }

    // ── 공휴일 유급 처리: 평일 공휴일의 고정 연장·야간 차감 (8h 유급은 기본급 유지) ──
    // 공휴일은 근로의무가 면제된 유급일 → 기본급(일할) 유지, 미근로 연장·야간만 차감
    let _legalHolOtH = 0, _legalHolNightH = 0;
    if (_legalHolSet.size > 0 && piContract?.schedule_json && _fixedCalc2) {
      let _schedL;
      try { _schedL = typeof piContract.schedule_json === 'string' ? JSON.parse(piContract.schedule_json) : piContract.schedule_json; } catch(e) { _schedL = null; }
      if (Array.isArray(_schedL)) {
        const _dayMapL = ['sun','mon','tue','wed','thu','fri','sat'];
        const _ppStartL = document.getElementById('pi-pay-period-start')?.value
          || `${_yr}-${String(_mo).padStart(2,'0')}-01`;
        const _ppEndL = document.getElementById('pi-pay-period-end')?.value
          || `${_yr}-${String(_mo).padStart(2,'0')}-${String(new Date(_yr,_mo,0).getDate()).padStart(2,'0')}`;
        // 급여기간 내 평일 공휴일 요일 수집 (주말 공휴일은 이미 휴일 처리)
        const _holDayKeys = new Set();
        _legalHolArr.forEach(_dsL => {
          if (_dsL < _ppStartL || _dsL > _ppEndL) return;
          const _dowL = new Date(_dsL + 'T00:00:00').getDay();
          if (_dowL === 0 || _dowL === 6) return;
          _holDayKeys.add(_dayMapL[_dowL]);
        });
        if (_holDayKeys.size > 0) {
          // 공휴일 요일을 "유급 8h 일반근로(연장·야간 없음)"로 치환해 재계산 → 차이만큼 차감
          const _modSched = _schedL.map(d => {
            if (_holDayKeys.has(d.day) && (d.active === true || d.active === 1)) {
              return { ...d, shifts: [{ start:'09:00', end:'17:00', breaks:[] }] };
            }
            return d;
          });
          const _holR = _calcFixedHoursFromSchedule(JSON.stringify(_modSched), _hw2, piContract.company_id);
          const _WK = (typeof WEEK_TO_MONTH !== 'undefined') ? WEEK_TO_MONTH : 365/12/7;
          _legalHolOtH    = Math.max(0, Math.round((_fixedCalc2.otHours    - _holR.otHours)    / _WK * 10) / 10);
          _legalHolNightH = Math.max(0, Math.round((_fixedCalc2.nightHours - _holR.nightHours) / _WK * 10) / 10);
        }
      }
    }
    const _lhMult = _sfInfo.isSmall ? { ot:1.0, night:0.0 } : { ot:1.5, night:0.5 };
    _piLegalHolOtP    = Math.round(_legalHolOtH    * _hw2 * _lhMult.ot);
    _piLegalHolNightP = Math.round(_legalHolNightH * _hw2 * _lhMult.night);
    // 차감 공휴일 row
    const _lhRow = document.getElementById('pi-ded-legalhol-row');
    let _hasLegalHolDed = false;
    if (_lhRow) {
      if (_legalHolOtH > 0 || _legalHolNightH > 0) {
        _hasLegalHolDed = true;
        _lhRow.style.display = '';
        const _lhHEl = document.getElementById('pi-ded-legalhol-hours-disp');
        const _lhPEl = document.getElementById('pi-ded-legalhol-pay-disp');
        const _lhFEl = document.getElementById('pi-ded-legalhol-formula');
        const _lhTotH = Math.round((_legalHolOtH + _legalHolNightH) * 10) / 10;
        const _lhTotP = _piLegalHolOtP + _piLegalHolNightP;
        if (_lhHEl) _lhHEl.value = '-' + fmtH2(_lhTotH) + 'h';
        if (_lhPEl) _lhPEl.value = '-' + won(_lhTotP);
        if (_lhFEl) _lhFEl.textContent = '↳ 공휴일 유급(8h 기본급 유지) · 연장 -' + fmtH2(_legalHolOtH) + 'h'
          + (_legalHolNightH > 0 ? ' · 야간 -' + fmtH2(_legalHolNightH) + 'h' : '');
      } else {
        _lhRow.style.display = 'none';
      }
    }

    // ── 차감 일반 row (일반근로 차감 내역) ──
    const _attLossWeekdayH = _piAttLossWeekdayH;
    // working_days: 결근일(평일)은 근로일수 일할에 이미 차감 → 차감 행은 지각·조퇴만 (2026-09-18)
    const _isWdMode = _prorationMethod === 'working_days';
    const _elLateTotal2 = (typeof _getPIEarlyLeaveHours === 'function' ? _getPIEarlyLeaveHours() : 0)
                        + (typeof _getPILateHours === 'function' ? _getPILateHours() : 0);
    const _lossForDed = _isWdMode ? _elLateTotal2 : _attLossWeekdayH;
    const _satHolWkLocal = _getPIFixedHours().satHolHoursW || 0;
    const _convertHForDed = _isWdMode ? Math.min(_satHolWkLocal, _elLateTotal2) : _satConvertH;
    const _convertPForDed = _isWdMode ? Math.round(_convertHForDed * _hw2) : _satConvertPayOffset;
    const _netNormalDedH = Math.max(0, _lossForDed - _convertHForDed);
    const _netNormalDedP = Math.max(0, Math.round(_lossForDed * _hw2) - _convertPForDed);
    _piNetNormalDedP = _netNormalDedP; // gross 차감액 (2026-09-15)
    // 차감시간 표시를 순차감(토요일 충당 반영) 기준으로 보정
    { const _dedHoursEl2 = document.getElementById('pi-ded-hours-disp');
      if (_dedHoursEl2) _dedHoursEl2.value = _netNormalDedH > 0 ? `-${_netNormalDedH.toFixed(1)}h` : '0h'; }
    const _normRow = document.getElementById('pi-ded-normal-row');
    let _hasNormalDed = false;
    if (_normRow) {
      if (_netNormalDedH > 0) {
        _hasNormalDed = true;
        _normRow.style.display = '';
        const _nHEl = document.getElementById('pi-ded-normal-hours-disp');
        const _nPEl = document.getElementById('pi-ded-normal-pay-disp');
        const _nFEl = document.getElementById('pi-ded-normal-formula');
        if (_nHEl) _nHEl.value = '-' + fmtH2(_netNormalDedH) + 'h';
        if (_nPEl) _nPEl.value = '-' + won(_netNormalDedP);
        if (_nFEl) _nFEl.textContent = '↳ ' + (_isWdMode ? '지각·조퇴' : '주중미근로') + ' -' + fmtH2(_lossForDed) + 'h × 1.0'
          + (_convertHForDed > 0 ? ' + 토요일충당 +' + fmtH2(_convertHForDed) + 'h × 1.0' : '')
          + ' = 순차감 -' + fmtH2(_netNormalDedH) + 'h';
      } else {
        _normRow.style.display = 'none';
        const _nHEl0 = document.getElementById('pi-ded-normal-hours-disp');
        const _nPEl0 = document.getElementById('pi-ded-normal-pay-disp');
        const _nFEl0 = document.getElementById('pi-ded-normal-formula');
        if (_nHEl0) _nHEl0.value = '0h';
        if (_nPEl0) _nPEl0.value = '0원';
        if (_nFEl0) _nFEl0.textContent = '';
      }
    }
    if (_attDedSection) {
      _attDedSection.style.display = (_hasNormalDed || _hasLegalHolDed || _hasFullOt || _hasFullNight || _hasFullHol || _partialOtH > 0 || _partialNightH > 0 || _partialHolH > 0) ? '' : 'none';
    }

    // ── 결근·지각·조퇴 차감(평일 기본급분) — gross 차감액(_netNormalDedP)과 동일 금액 사용 (2026-09-15)
    const _totalDeduction = _netNormalDedP;

    // ── 휴업수당 계산 (근로기준법 제46조) ──
    // 5인 미만 사업장: 0원 (법적 의무 없음)
    // 5인 이상: 평균임금 70% (단, 통상임금 100%를 초과할 수 없음)
    const _dailyOrdinaryWage = Math.round(_hw2 * _hpd2); // 1일 통상임금
    let _dailyAvgWage = 0; // 표시용 (하단 hint)
    _layoffPay = 0;
    if (!_isSmall && _layoffDays > 0) {
      const _layoffEmpId = document.getElementById('pi-employee')?.value || '';
      _dailyAvgWage = _layoffEmpId ? _calcDailyAverageWage(_layoffEmpId, _yr, _mo) : 0;
      if (_dailyAvgWage > 0) {
        // 평균임금의 70% (통상임금 상한)
        const _dailyLayoffRate = Math.min(Math.round(_dailyAvgWage * 0.7), _dailyOrdinaryWage);
        _layoffPay = _dailyLayoffRate * _layoffDays;
      } else {
        // 평균임금 산출 불가(신규입사 등) → 통상임금 70%로 폴백
        _layoffPay = Math.round(_dailyOrdinaryWage * 0.7 * _layoffDays);
      }
    }

    // ── 출산전후휴가 급여 계산 (우선지원대상기업 기준) ──
    let _maternityDayLabelStr = '';
    // 고용보험 지급: 통상임금 100% (월 상한 220만원)
    // 회사 보충지급: Max(0, 통상임금 - 2,200,000원) ÷ 30 × 일수
    // ※ dayNumber 기준: 1~60일차만 회사 보충, 61~90일차는 고용보험 전액
    // ※ 본 시스템은 대기업 대상이 아님 → 우선지원대상기업 기준만 적용
    const MATERNITY_CAP_MONTHLY = 2200000;
    const _maternityEntries = _absentDataAll.filter(d => d.type === 'maternity_paid');
    if (_maternityEntries.length > 0 && piContract) {
      let _maternityDays = 0, _maternitySubsidyDays = 0;
      const _maternityDayLabels = [];
      _maternityEntries.forEach(d => {
        const expanded = (typeof _atlExpandDateRange === 'function')
          ? _atlExpandDateRange(d.date, d.dateTo || '')
          : [d.date];
        const startDayNum = d.dayNumber || 1; // dayNumber 없으면 1일차로 가정 (폴백)
        expanded.forEach((date, i) => {
          const dayNum = startDayNum + i;
          _maternityDays++;
          if (dayNum <= 60) _maternitySubsidyDays++; // 1~60일차: 회사 보충
          // 61~90일차: 고용보험 100% → 회사 부담 없음
        });
        if (expanded.length > 0) {
          const endDayNum = startDayNum + expanded.length - 1;
          _maternityDayLabels.push(`${startDayNum}~${endDayNum}일차`);
        }
      });
      if (_maternityDays > 0) {
        const _dailyCap = Math.round(MATERNITY_CAP_MONTHLY / 30);
        _maternityPay = Math.max(0, Math.round((_dailyOrdinaryWage - _dailyCap) * _maternitySubsidyDays));
        // 일차 정보를 라벨에 저장 (추후 표시용)
        _maternityDayLabelStr = _maternityDayLabels.join(', ');
      }
    }

    // ── 소급 근태 항목별 금액 산출 (과지급 환수액 포함) ──
    const _retroItemLines = [];
    _retroOverpaymentTotal = 0;
    const _retroTypeLabels = {
      industrial:'산재', maternity_paid:'출산(유급)', maternity_unpaid:'출산(무급)',
      paternity_paid:'배우자출산', childcare_leave:'육아휴직',
      unauthorized:'무단결근', sick_unpaid:'무급병가', menstrual:'생리휴가',
      family_care:'가족돌봄', layoff_leave:'휴업휴직'
    };
    _retroAbsData.forEach(d => {
      const expanded = (typeof _atlExpandDateRange === 'function')
        ? _atlExpandDateRange(d.date, d.dateTo || '')
        : [d.date];
      const filtered = expanded.filter(dt => !_legalHolSet.has(dt)); // 공휴일 → 환수·차감 보호
      const days = filtered.length;
      const typ = d.type || 'unauthorized';
      const dateLabel = (d.date||'').replace(/^\d{4}-/, '');

      if (_ZERO_DEDUCT_TYPES.has(typ)) {
        // 산재·출산·육아휴직 등: 공단/고용보험 지급분 → 전기 회사 과지급 환수
        const recovery = Math.round(days * _hpd2 * _hw2);
        _retroOverpaymentTotal += recovery;
        _retroItemLines.push({ date: dateLabel, label: _retroTypeLabels[typ]||typ, days, amount: recovery, isRecovery: true });
      } else if (typ === 'sick_paid') {
        const rate = parseFloat(d.rate) || 0;
        const deductRate = Math.max(0, 100 - rate) / 100;
        const amt = Math.round(days * _hpd2 * _hw2 * deductRate);
        _retroItemLines.push({ date: dateLabel, label: `유급병가(${rate}%)`, days, amount: amt, isRecovery: false });
      } else if (_FULL_DEDUCT_TYPES.has(typ)) {
        const amt = Math.round(days * _hpd2 * _hw2);
        const lbl = typ === 'sick_unpaid' ? '무급병가' : typ === 'menstrual' ? '생리휴가' : typ === 'family_care' ? '가족돌봄' : '결근';
        _retroItemLines.push({ date: dateLabel, label: lbl, days, amount: amt, isRecovery: false });
      } else {
        _retroItemLines.push({ date: dateLabel, label: '결근', days, amount: Math.round(days * _hpd2 * _hw2), isRecovery: false });
      }
    });

    // 소급 행 갱신
    const _retroRow = document.getElementById('pi-retro-attendance-row');
    const _retroText = document.getElementById('pi-retro-attendance-text');
    if (_retroRow && _retroText && _retroItemLines.length > 0) {
      _retroRow.style.display = '';
      const _retroHtml = _retroItemLines.map(item => {
        const _icon = item.isRecovery ? '↩' : '−';
        const _suffix = item.isRecovery ? ' 환수' : ' 차감';
        return `<span style="font-size:11px;display:inline-block;background:${item.isRecovery?'#fef3c7':'#fef2f2'};color:${item.isRecovery?'#92400e':'#dc2626'};padding:2px 6px;border-radius:4px;margin:1px 2px;white-space:nowrap;">${item.date} ${item.label} ${item.days}일 ${_icon} ${won(item.amount)}${_suffix}</span>`;
      }).join('');
      // 소급 주휴수당 과지급 환수 추가
      if (_retroHolidayOverpay > 0) {
        _retroHtml += `<span style="font-size:11px;display:inline-block;background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;margin:1px 2px;white-space:nowrap;">주휴수당 ↩ ${won(_retroHolidayOverpay)} 환수</span>`;
      }
      _retroText.innerHTML = _retroHtml;
    } else if (_retroRow) {
      _retroRow.style.display = 'none';
    }

    // ── 과지급 환수액을 차감 총액에 포함 ──
    const _totalRetroRecovery = _retroOverpaymentTotal + _retroHolidayOverpay;
    const _totalDeductionWithRetro = _totalDeduction + _totalRetroRecovery;

    if(_dedRow && _dedDisp){
      if(_totalDeductionWithRetro > 0 || _layoffDays > 0 || _maternityPay > 0 || _satConvertH > 0){
        _dedRow.style.display = '';
        const _plusParts = [];
        if(_layoffDays > 0) _plusParts.push('+' + won(_layoffPay));
        if(_maternityPay > 0) _plusParts.push('+' + won(_maternityPay));
        _dedDisp.value = (_totalDeductionWithRetro > 0 ? '-' + won(_totalDeductionWithRetro) : (_satConvertH > 0 ? '0원' : ''))
          + ((_totalDeductionWithRetro > 0 || _satConvertH > 0) && _plusParts.length > 0 ? ' · ' : '')
          + _plusParts.join(' · ');
        _dedDisp.classList.toggle('pi-deduction-has-allowance', _layoffDays > 0 || _maternityPay > 0);
        const parts = [..._absentLabelParts];
        // 소급 과지급 환수 항목 추가
        _retroItemLines.filter(item => item.isRecovery).forEach(item => {
          parts.push(`소급 ${item.label} ${item.days}일 환수 ${won(item.amount)}`);
        });
        if (_retroHolidayOverpay > 0) parts.push(`소급 주휴수당 환수 ${won(_retroHolidayOverpay)}`);
        if(_elHours > 0) parts.push(`조퇴 ${_elHours.toFixed(1)}h`);
        if(_lateHours > 0) parts.push(`지각 ${_lateHours.toFixed(1)}h`);
        if(_satConvertH > 0) parts.push(`토요일 ${fmtH2(_satConvertH)}h 일반전환(주중40h충당 ×1.0)`);
        if(_layoffDays > 0) {
          const _layoffFormula = _isSmall
            ? '5인미만 면제'
            : (_dailyAvgWage > 0
              ? `min(평균임금 ${won(_dailyAvgWage)}×70%, 통상임금 ${won(_dailyOrdinaryWage)}) × ${_layoffDays}일`
              : `통상임금 ${won(_dailyOrdinaryWage)} × 70% × ${_layoffDays}일`);
          parts.push(`휴업수당 ${won(_layoffPay)} (${_layoffFormula})`);
        }
        if(_maternityPay > 0) parts.push(`출산휴가 급여 ${won(_maternityPay)}${_maternityDayLabelStr ? ' (' + _maternityDayLabelStr + ')' : ''}`);
        if(_dedDetail) _dedDetail.textContent = parts.join(' · ');
        if(_dedLabel) _dedLabel.textContent = (_layoffDays > 0 || _maternityPay > 0 || _retroOverpaymentTotal > 0) ? '결근·조퇴·지각 차감 및 법정수당' : '결근·조퇴·지각 차감';
      } else {
        _dedRow.style.display = 'none';
      }
      // simple wrap 숨기기 + 고정수당·차감도 숨김
      const sw = document.getElementById('pi-ot-pay-simple-wrap');
      if(sw) sw.style.display = 'none';
      // 자동산출 패널은 CSS(#pi-work-auto-panel display:none !important)로 항상 숨김 (2026-09-18)
      // 실제 지급 기본급 행 표시 (계약 있을 때 — 2026-09-17)
      const _baseInlineRow = document.getElementById('pi-row-base-actual-inline');
      if(_baseInlineRow) _baseInlineRow.style.display = '';
    }
  } else {
    // 계약 없을 때 simple disp 사용
    const dOtS    = document.getElementById('pi-ot-pay-disp-simple');
    const dNightS = document.getElementById('pi-night-pay-disp-simple');
    const dHolS   = document.getElementById('pi-hol-pay-disp-simple');
    if(dOtS)    dOtS.textContent    = won(otPay);
    if(dNightS) dNightS.textContent = won(nightPay);
    if(dHolS)   dHolS.textContent   = won(holPay);
    const sw = document.getElementById('pi-ot-pay-simple-wrap');
    if(sw) sw.style.display = '';
    const wp = document.getElementById('pi-work-auto-panel');
    if(wp) wp.style.display = 'none';
    // 실제 지급 기본급 행 숨김 (계약 없음 — 2026-09-17)
    const _baseInlineRowN = document.getElementById('pi-row-base-actual-inline');
    if(_baseInlineRowN) _baseInlineRowN.style.display = 'none';
    // 차감 행 숨김
    const _dedRow2 = document.getElementById('pi-deduction-row');
    if(_dedRow2) _dedRow2.style.display = 'none';
    // 합산 행 잔재값 방지: 고정·차감 표시 필드 초기화 (이전 계약 값이 남지 않도록 — 2026-09-18)
    ['pi-fixed-ot-hours-disp','pi-fixed-ot-pay-disp','pi-fixed-night-hours-disp','pi-fixed-night-pay-disp',
     'pi-fixed-hol-hours-disp','pi-fixed-hol-pay-disp',
     'pi-ot-pay-disp','pi-night-pay-disp','pi-hol-pay-disp',
     'pi-ded-ot-hours-disp','pi-ded-ot-pay-disp','pi-ded-night-hours-disp','pi-ded-night-pay-disp',
     'pi-ded-hol-hours-disp','pi-ded-hol-pay-disp','pi-ded-normal-hours-disp','pi-ded-normal-pay-disp']
      .forEach(id => { const _el = document.getElementById(id); if(_el) _el.value = id.endsWith('hours-disp') ? '0h' : '0원'; });
  }

  // 고정 연장/야간/휴일근로수당: 근무시간표 기준 자동계산
  const _fixedCalc      = _getPIFixedHours();
  const _fixedOtPay    = _fixedCalc.otPay;
  const _fixedNightPay = _fixedCalc.nightPay;
  const _fixedHolPay   = Math.max(0, _fixedCalc.holPay - _piSatPremiumLoss); // 토요일 일반전환 가산분 제거
  _updatePIFixedTopRows(); // 산정기준 고정수당 행 갱신 (판정 확정 반영 — 2026-09-17)
  // ── 커스텀 항목 합산 헬퍼 ──────────────────────────────────────────
  const _sumCustomOrd = () => {
    let sum = 0;
    for (let i = 0; i < _piCustomOrdCount; i++) {
      sum += gv(`pi-custom-ord-${i}`);
    }
    return sum;
  };
  const _sumCustomFixed = (payTypeFilter) => {
    let sum = 0;
    for (let i = 0; i < _piCustomFixedCount; i++) {
      const amt = gv(`pi-custom-fixed-${i}`);
      const el = document.getElementById(`pi-custom-fixed-${i}`);
      const pt = el?.dataset?.paytype || 'fixed';
      if (payTypeFilter === 'all' || pt === payTypeFilter || (payTypeFilter === 'taxable' && pt !== 'receipt')) {
        sum += amt;
      }
    }
    return sum;
  };
  const _customOrdSum = _sumCustomOrd();
  const _customFixedGross = _sumCustomFixed('all');
  const _customFixedStd = _sumCustomFixed('taxable'); // receipt 제외, daily+fixed 포함
  const _etcGross = _sumPIEtcAllowance('all');
  const _etcStd = _sumPIEtcAllowance('taxable'); // receipt 제외

  // ── 지급총액: 주휴수당은 기본급(시급×209h, 주휴 35h 포함)에 이미 포함 → 미가산 ──
  //    평일 기본급 차감(_piNetNormalDedP) 반영 (2026-09-15)
  const gross=gv('pi-base')+gv('pi-site')+gv('pi-remote-area')+gv('pi-position')+gv('pi-skill')+gv('pi-license')+gv('pi-transport')+gv('pi-meal')+gv('pi-childcare')+gv('pi-research')+otPay+nightPay+holPay+_fixedOtPay+_fixedNightPay+_fixedHolPay+gv('pi-annual-pay')+gv('pi-bonus')+gv('pi-performance')+gv('pi-communication')+gv('pi-fitness')+gv('pi-self-dev')+gv('pi-book')+gv('pi-overseas')+_layoffPay+_maternityPay - _retroOverpaymentTotal - _retroHolidayOverpay + _customOrdSum + _customFixedGross + _etcGross - _fullWeekOtP - _fullWeekNightP - _fullWeekHolP - _piLegalHolOtP - _piLegalHolNightP - _partialOtP - _partialNightP - _partialHolP - _piNetNormalDedP;
  // ── 통상임금(보수월액) 계산 ──────────────────────────────────────────
  // · receipt(영수증 청구): 실비변상적 급여 → 전액 비과세 → std 제외
  // · daily(출근일수에 따름): 근로의 대가 → 과세 → std 포함
  // · fixed(매월 정기지급): 근로의 대가 → 과세 → std 포함
  // · 비과세 항목(car/meal/research/childcare): fixed/daily 여부 관계없이 월 20만원 한도
  const _TAX_EXEMPT_CAP = 200000;
  const _piTaxCfg = _getPITaxCfg();
  // 비과세 수당의 월 누적 합산 (일급제·주급제·이전 계약 포함)
  // → 같은 직원·같은 달(매월 1일부터)의 다른 확정 급여에서 이미 비과세 처리된 금액을 제외한 잔여 한도 적용
  // 근거: 소득세법 제12조 — 비과세는 월 20만원 한도 (지급주기와 무관하게 월 단위 누적)
  const _teColMap = {
    car:        ['transportation_allowance','self_driving_allowance','car_maintenance'],
    meal:       ['meal_allowance'],
    research:   ['research_allowance'],
    childcare:  ['childcare_allowance'],
    remote_area:['remote_area_allowance'],
  };
  const _piUsedTaxExempt = (field) => {
    const _empId = document.getElementById('pi-employee')?.value || '';
    const _yr = parseInt(document.getElementById('pi-year')?.value) || 0;
    const _mo = parseInt(document.getElementById('pi-month')?.value) || 0;
    if(!_empId || !_yr || !_mo) return 0;
    const _cols = _teColMap[field];
    if(!_cols) return 0;
    let _used = 0;
    const _coId = currentGlobalCompanyId || document.getElementById('pi-company')?.value || '';
    (allPayrolls||[]).forEach(p => {
      if(p.is_draft) return;
      if(piEditPayrollId && p.id === piEditPayrollId) return; // 현재 편집 중 레코드 제외
      if(p.employee_id !== _empId) return;
      if(_coId && p.company_id && p.company_id !== _coId) return; // 동일 고객사만
      if(Number(p.pay_year) !== _yr || Number(p.pay_month) !== _mo) return;
      let _recAmt = 0;
      _cols.forEach(c => { _recAmt += Number(p[c]) || 0; });
      _used += Math.min(_recAmt, _TAX_EXEMPT_CAP); // 각 레코드의 비과세 적용분(한도 내)
    });
    return _used;
  };
  // ── 보수월액 = 지급총액 − 비과세 제외분 (2026-09-18 전면 정리) ──
  // · 비과세 한도 항목(car/meal/research/childcare/remote_area): 한도 내 금액만 제외
  //   (보육수당은 자녀 1인당 월 20만원 한도) — 고객사 설정에 명시적 false가 없으면 기본 비과세
  // · 영수증 청구(receipt)·미선택('') 지급유형 항목: 전액 제외
  const _stdExempt = (field, id, ptKey) => {
    const amt = gv(id);
    // receipt(영수증 청구) → 전액 비과세 / 미선택('') → 통상임금 미포함(전액 제외)
    if (ptKey){
      const _pt = _getPIPayTypeVal(ptKey);
      if (_pt === 'receipt' || _pt === '') return amt;
    }
    // 비과세 한도 항목만 한도 적용 (field null이면 과세 — 제외 0)
    if (!field) return 0;
    if (_piTaxCfg[`${field}_tax_exempt`] === false) return 0; // 명시적 비과세 해제
    if (field === 'childcare'){
      const _chCnt = Math.max(0, parseInt(document.getElementById('pi-dependents')?.value || '0') || 0);
      return Math.min(amt, _TAX_EXEMPT_CAP * _chCnt);
    }
    // 같은 달 다른 급여(이전 계약 포함)에서 이미 비과세 처리된 금액을 제외한 잔여 한도
    const _remain = Math.max(0, _TAX_EXEMPT_CAP - _piUsedTaxExempt(field));
    return Math.min(amt, _remain);
  };
  const std = gross
    - _stdExempt('car',         'pi-transport',     'transport')
    - _stdExempt('meal',        'pi-meal',          'meal')
    - _stdExempt('research',    'pi-research',      'research')
    - _stdExempt('childcare',   'pi-childcare',     'childcare')
    - _stdExempt('remote_area', 'pi-remote-area',   null)
    - _stdExempt(null,          'pi-communication', 'communication')
    - _stdExempt(null,          'pi-fitness',       'fitness')
    - _stdExempt(null,          'pi-self_dev',      'self_dev')
    - _stdExempt(null,          'pi-book',          'book')
    - _stdExempt(null,          'pi-overseas',      'overseas')
    - (_customFixedGross - _customFixedStd)   // 고정수당 커스텀: receipt 제외
    - (_etcGross - _etcStd);                  // 기타수당: receipt 제외
  const curStd=gv('pi-std-pay');
  // 확정액 기준: 보수월액 입력란이 없으므로 항상 자동 갱신.
  // 요율 기준: 직접 수정 가능 → 사용자 입력값 보존 (빈 값일 때만 자동 갱신). (2026-09-18)
  const isFixed = _getPIInsuranceBasis() === 'fixed_amount';
  if(isFixed || !curStd || curStd === 0) setAmountVal('pi-std-pay', std);
  if(isFixed) calcPIFixed(gross);
  else calcPIDeductions(gross);
  // ── 근태 차감 내역 요약 갱신 (근태 관리 표 아래) ──
  _updatePIAttDeductionSummary();
  // ── 총 근로시간 재계산 (결근일 고정 근로시간 차감 반영 — 2026-09-17) ──
  if(typeof calcPITotalHours === 'function') calcPITotalHours();
  // ── 추가 근로 표시 갱신 (금액 산출 후 — 2026-09-17) ──
  _setPIOtAutoDisp(_calcPIOvertimeHours());
}
function calcPIManual(){
  // 수당 표시값 파싱 (패널 방식/단순 방식 모두 체크)
  const _parsePay=id=>{
    const el=document.getElementById(id);
    if(!el) return 0;
    const raw = (el.value !== undefined ? el.value : el.textContent) || '';
    return parseFloat(raw.replace(/[^0-9]/g,'')) || 0;
  };
  const otPay    = _parsePay('pi-ot-pay-disp')    || _parsePay('pi-ot-pay-disp-simple');
  const nightPay = _parsePay('pi-night-pay-disp') || _parsePay('pi-night-pay-disp-simple');
  const holPay   = _parsePay('pi-hol-pay-disp')   || _parsePay('pi-hol-pay-disp-simple');
  // 커스텀 항목 합산 헬퍼 (calcPI 본문 스코프와 분리 — 외부 호출 시 ReferenceError 방지, 2026-09-18)
  const _sumCustomOrd = () => { let sum = 0; for(let i = 0; i < _piCustomOrdCount; i++) sum += gv(`pi-custom-ord-${i}`); return sum; };
  const _sumCustomFixed = (payTypeFilter) => {
    let sum = 0;
    for(let i = 0; i < _piCustomFixedCount; i++){
      const amt = gv(`pi-custom-fixed-${i}`);
      const el = document.getElementById(`pi-custom-fixed-${i}`);
      const pt = el?.dataset?.paytype || 'fixed';
      if(payTypeFilter === 'all' || pt === payTypeFilter) sum += amt;
    }
    return sum;
  };
  const gross=gv('pi-base')+gv('pi-site')+gv('pi-remote-area')+gv('pi-position')+gv('pi-skill')+gv('pi-license')
             +gv('pi-transport')+gv('pi-meal')+gv('pi-childcare')+gv('pi-research')+gv('pi-fitness')+gv('pi-self-dev')+gv('pi-book')+gv('pi-overseas')
             +otPay+nightPay+holPay
             +gv('pi-annual-pay')+gv('pi-bonus')+gv('pi-performance')+gv('pi-communication')+_layoffPay+_maternityPay - _retroOverpaymentTotal - _retroHolidayOverpay + _sumCustomOrd() + _sumCustomFixed('all');
  const isFixed = _getPIInsuranceBasis() === 'fixed_amount';
  if(isFixed) calcPIFixed(gross);
  else calcPIDeductions(gross);
}

// ── 일용근로자 원천징수 특례 (소득세법 시행령) ──
// 1일당 임금에서 150,000원 공제 후 6% (지방소득세 = 소득세×10% 별도)
// 소득세+지방소득세 합계 1,000원 미만 → 소액부징수 (부과하지 않음)
function _calcDailyIncomeTax(dailyWage){
  if(dailyWage <= 0) return { incomeTax: 0, localTax: 0 };
  if(dailyWage <= 150000) return { incomeTax: 0, localTax: 0 };
  const incomeTax = Math.round((dailyWage - 150000) * 0.06);
  const localTax  = Math.floor(incomeTax * 0.1 / 10) * 10;
  if(incomeTax + localTax < 1000) return { incomeTax: 0, localTax: 0 }; // 소액부징수
  return { incomeTax, localTax };
}

// ── 소득세 계산용 부양가족 수 (무계약은 직접 입력 필드, 계약 직원은 직원정보 필드) ──
function _getPITaxDependents(){
  const id = (piContract && piContract.is_virtual) ? 'pi-tax-dependents-input' : 'pi-dependents';
  const el = document.getElementById(id);
  return Math.max(1, parseInt(el?.value || '1') || 1);
}

// ── 소득세 계산: 간이세액표 기반 (데이터 없으면 하드코딩 근사식 폴백) ──
// 입력: std(보수월액), dependents(부양가족 수)
// 반환: { incomeTax, localTax, fromTable, usedYear }
function _calcIncomeTax(std, dependents){
  if(std <= 0) return { incomeTax:0, localTax:0, fromTable:false, usedYear:null };

  // ① 급여 년도 기준 과세기준표 조회
  const yr = parseInt(document.getElementById('pi-year')?.value) || new Date().getFullYear();
  let tableYear = yr;
  let rows = (typeof _TAX_BRACKET_DATA !== 'undefined') ? _TAX_BRACKET_DATA[yr] : null;

  // ② 해당 연도 없으면 최신 연도 폴백
  if(!rows && typeof _TAX_BRACKET_DATA !== 'undefined'){
    const availYears = Object.keys(_TAX_BRACKET_DATA).map(Number).sort((a,b)=>b-a);
    if(availYears.length > 0){
      tableYear = availYears[0];
      rows = _TAX_BRACKET_DATA[tableYear];
    }
  }

  // ③ 간이세액표 조회
  if(rows && rows.length > 0 && typeof _getTaxForDep === 'function'){
    const row = rows.find(r => std >= r[0] && std < r[1]);
    if(row){
      const incomeTax = _getTaxForDep(row, dependents);
      const localTax = Math.floor(incomeTax * 0.1 / 10) * 10;
      return { incomeTax, localTax, fromTable:true, usedYear:tableYear };
    }
    // 표 범위 초과: 최고 구간 초과 시 마지막 행 기준
    const lastRow = rows[rows.length - 1];
    if(std >= lastRow[0]){
      const incomeTax = _getTaxForDep(lastRow, dependents);
      const localTax = Math.floor(incomeTax * 0.1 / 10) * 10;
      return { incomeTax, localTax, fromTable:true, usedYear:tableYear };
    }
    // 표 범위 미만 (106만원 미만): 소득세 0
    return { incomeTax:0, localTax:0, fromTable:true, usedYear:tableYear };
  }

  // ④ 폴백: 하드코딩 근사식 (과세기준표 데이터 없을 때만)
  const R = _getPIRates();
  const taxBase = std - Math.round(std * (R.pensionRate + R.healthRate + R.employRate)) - 150000;
  let incomeTax = 0;
  if(taxBase > 0){
    if(taxBase <= 1060000) incomeTax = 0;
    else if(taxBase <= 1500000) incomeTax = Math.round((taxBase - 1060000) * 0.06);
    else if(taxBase <= 3000000) incomeTax = Math.round(26400 + (taxBase - 1500000) * 0.15);
    else if(taxBase <= 4500000) incomeTax = Math.round(251400 + (taxBase - 3000000) * 0.24);
    else if(taxBase <= 8000000) incomeTax = Math.round(611400 + (taxBase - 4500000) * 0.35);
    else incomeTax = Math.round(1836400 + (taxBase - 8000000) * 0.38);
    incomeTax = Math.max(0, incomeTax - Math.max(0, (dependents - 1) * 15000));
  }
  const localTax = Math.floor(incomeTax * 0.1 / 10) * 10;
  return { incomeTax, localTax, fromTable:false, usedYear:null };
}

// ── 요율 기준 자동 계산 ──
function calcPIDeductions(gross){
  const std=gv('pi-std-pay')||gross;
  const dependents=_getPITaxDependents();
  const R = _getPIRates();

  // ── 4대보험 적용 제외 판정 ──
  // 등기임원·대표자·특수관계인: 근로기준법상 근로자 아님 → 4대보험 직장가입자 제외
  const _isSocialInsExempt = piContract && (
    piContract.contract_type === CONTRACT_TYPE.EXECUTIVE ||
    piContract.contract_type === CONTRACT_TYPE.REPRESENTATIVE ||
    piContract.contract_type === CONTRACT_TYPE.RELATED_PARTY
  );
  // 주 15시간 미만 단시간: 건강보험·장기요양 직장가입자 제외 (국민건강보험법 제6조)
  const _weeklyHForIns = piContract
    ? (parseFloat(piContract.work_hours_per_day)||0) * (parseFloat(piContract.work_days_per_week)||0)
    : 40;
  const _isShortHourWorker = _weeklyHForIns > 0 && _weeklyHForIns < 15;

  // 일용직: 국민연금·건강보험·장기요양은 월 8일 이상 근무 시에만 적용 (고용보험은 항상 필수)
  // 근거: 국민연금법·국민건강보험법 — 일용근로자는 1개월 동안 8일 이상 근무한 달부터 당월 자격 취득
  // 해당 월 근로일수 = 이전 계약(연속성 무관) 포함 모든 근로실적 합산
  const _piWorkDays = parseFloat(document.getElementById('pi-work-days')?.value || 0) || 0; // 현재 레코드 (원천징수 일당 산정용)
  const _piMonthlyWD = _piMonthlyWorkTotals().days; // 월 합산 근로일수 (4대보험 판정용)
  const _isDailyUnder8 = piContract?.contract_type === CONTRACT_TYPE.DAILY && _piMonthlyWD > 0 && _piMonthlyWD < 8;

  // 근로자별 적용제외: 계약서 insurance_* 필드가 명시적으로 false이면 해당 보험 공제 제외
  const _insPensionOff = piContract?.insurance_pension === false || piContract?.insurance_pension === 'false';
  const _insHealthOff  = piContract?.insurance_health  === false || piContract?.insurance_health  === 'false';
  const _insEmployOff  = piContract?.insurance_employment === false || piContract?.insurance_employment === 'false';

  // 국민연금: 하한(월 37만원 이하 면제) 없음, 상한 적용
  // ── 4대보험: 계산 결과 10원 미만 절사 (2026-09-21) ──
  const _trunc10 = v => (v > 0 ? Math.floor(v / 10) * 10 : v);
  const pension = (_isSocialInsExempt || _insPensionOff || _isDailyUnder8)
    ? 0
    : _trunc10(Math.round(Math.min(std, R.pensionCap) * R.pensionRate));
  const health  = (_isSocialInsExempt || _isShortHourWorker || _insHealthOff || _isDailyUnder8)
    ? 0
    : _trunc10(Math.round(std * R.healthRate));
  const ltCare  = (_isSocialInsExempt || _isShortHourWorker || _insHealthOff || _isDailyUnder8)
    ? 0
    : _trunc10(Math.round(health * R.ltcareRate));
  const empIns  = (_isSocialInsExempt || _insEmployOff)
    ? 0
    : _trunc10(Math.round(std * R.employRate));
  // 소득세: 일용직=원천징수 특례(일당-15만)×6%·소액부징수, 그 외=간이세액표
  const _isDailyTax = piContract?.contract_type === CONTRACT_TYPE.DAILY;
  let taxResult;
  if(_isDailyTax && _piWorkDays > 0 && gross > 0){
    const _dailyTax = _calcDailyIncomeTax(gross / _piWorkDays); // 일당 기준
    taxResult = {
      incomeTax: _dailyTax.incomeTax * _piWorkDays,
      localTax:  _dailyTax.localTax  * _piWorkDays,
      fromTable: false, usedYear: null
    };
  } else {
    taxResult = _calcIncomeTax(std, dependents);
  }
  const incomeTax = taxResult.incomeTax;
  const localTax = taxResult.localTax;
  const yearEnd=gv('pi-yearend'), healthAdj=0, healthAdjRetro=gv('pi-health-adj-retro');
  const healthAdjYearend=gv('pi-health-adj-yearend'), ltcareAdjYearend=gv('pi-ltcare-adj-yearend');
  const pensionRetro=gv('pi-national-pension-retro'), ltcareAdj=gv('pi-ltcare-adj'), empinsAdj=gv('pi-empins-adj');
  const advance=gv('pi-advance');
  const totalDed=pension+health+ltCare+empIns+incomeTax+localTax+yearEnd+healthAdj+healthAdjRetro+healthAdjYearend+ltcareAdjYearend
    +pensionRetro+ltcareAdj+empinsAdj+advance;
  const net=gross-totalDed;
  document.getElementById('pi-ded-detail').innerHTML=`
    <div style="display:flex;justify-content:space-between"><span style="color:#888">소득세 (부양가족 ${dependents}인${taxResult.fromTable?' · '+taxResult.usedYear+'년 간이세액표':(_isDailyTax?' · 일용 원천징수 (일당-15만)×6%':'')})</span><span>${won(incomeTax)}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:#888">주민세 (소득세×10%)</span><span>${won(localTax)}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:#888">국민연금 (보수월액×${R.pensionLabel})${_isSocialInsExempt||_isDailyUnder8?'<span style=\"font-size:10px;color:#9ca3af;\"> 적용제외</span>':''}</span><span>${won(pension)}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:#888">건강보험 (보수월액×${R.healthLabel})${_isSocialInsExempt||_isShortHourWorker||_isDailyUnder8?'<span style=\"font-size:10px;color:#9ca3af;\"> 적용제외</span>':''}</span><span>${won(health)}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:#888">장기요양보험 (건강보험×${R.ltcareLabel})${_isSocialInsExempt||_isShortHourWorker||_isDailyUnder8?'<span style=\"font-size:10px;color:#9ca3af;\"> 적용제외</span>':''}</span><span>${won(ltCare)}</span></div>
    ${_isSocialInsExempt ? '' : `<div style="display:flex;justify-content:space-between"><span style="color:#888">고용보험 (보수월액×${R.employLabel})</span><span>${won(empIns)}</span></div>`}
    ${pensionRetro ? `<div style="display:flex;justify-content:space-between"><span style="color:#888">국민연금 소급분</span><span>${won(pensionRetro)}</span></div>` : ''}
    ${ltcareAdj ? `<div style="display:flex;justify-content:space-between"><span style="color:#888">장기요양보험 정산</span><span>${won(ltcareAdj)}</span></div>` : ''}
    ${empinsAdj ? `<div style="display:flex;justify-content:space-between"><span style="color:#888">고용보험 정산</span><span>${won(empinsAdj)}</span></div>` : ''}`;
  _piFinalize(gross,std,incomeTax,localTax,health,ltCare,pension,empIns,totalDed,net,yearEnd,healthAdj,healthAdjRetro,healthAdjYearend,ltcareAdjYearend,advance);
}

// ── 확정액 기준: 직접 입력 + 소득세만 자동계산 ──
function calcPIFixed(gross){
  if(gross===undefined){
    const _pf=id=>{
      const el=document.getElementById(id);
      if(!el) return 0;
      const raw = (el.value !== undefined ? el.value : el.textContent) || '';
      return parseFloat(raw.replace(/[^0-9]/g,'')) || 0;
    };
    const otPay=   _pf('pi-ot-pay-disp')    || _pf('pi-ot-pay-disp-simple');
    const nightPay=_pf('pi-night-pay-disp') || _pf('pi-night-pay-disp-simple');
    const holPay=  _pf('pi-hol-pay-disp')   || _pf('pi-hol-pay-disp-simple');
    gross=gv('pi-base')+gv('pi-site')+gv('pi-remote-area')+gv('pi-position')+gv('pi-skill')+gv('pi-license')+gv('pi-transport')+gv('pi-meal')+gv('pi-childcare')+gv('pi-research')+otPay+nightPay+holPay+gv('pi-annual-pay')+gv('pi-bonus')+gv('pi-performance')+gv('pi-communication')+gv('pi-fitness')+gv('pi-self-dev')+gv('pi-book')+gv('pi-overseas')+_layoffPay+_maternityPay - _retroOverpaymentTotal - _retroHolidayOverpay;
  }
  const std=gv('pi-std-pay')||gross;

  // ── 4대보험 적용 제외 판정 (확정액 기준도 동일 적용) ──
  const _isSocialInsExemptFixed = piContract && (
    piContract.contract_type === CONTRACT_TYPE.EXECUTIVE ||
    piContract.contract_type === CONTRACT_TYPE.REPRESENTATIVE ||
    piContract.contract_type === CONTRACT_TYPE.RELATED_PARTY
  );
  const _weeklyHForInsFixed = piContract
    ? (parseFloat(piContract.work_hours_per_day)||0) * (parseFloat(piContract.work_days_per_week)||0)
    : 40;
  const _isShortHourFixed = _weeklyHForInsFixed > 0 && _weeklyHForInsFixed < 15;

  const _insPensionOffF = piContract?.insurance_pension === false || piContract?.insurance_pension === 'false';
  const _insHealthOffF  = piContract?.insurance_health  === false || piContract?.insurance_health  === 'false';
  const _insEmployOffF  = piContract?.insurance_employment === false || piContract?.insurance_employment === 'false';

  // 일용직: 국민연금·건강보험·장기요양은 월 8일 이상 근무 시에만 적용 (고용보험 항상)
  // 해당 월 근로일수 = 이전 계약(연속성 무관) 포함 모든 근로실적 합산
  const _piWorkDaysF = parseFloat(document.getElementById('pi-work-days')?.value || 0) || 0; // 현재 레코드
  const _piMonthlyWDF = _piMonthlyWorkTotals().days; // 월 합산 근로일수
  const _isDailyUnder8F = piContract?.contract_type === CONTRACT_TYPE.DAILY && _piMonthlyWDF > 0 && _piMonthlyWDF < 8;

  // ── 무계약 인원(대표자·등기임원·특수관계인): 고용보험만 가입대상 아님 —
  //    국민연금·건강보험·장기요양은 직접 입력값 그대로 사용 (2026-09-18) ──
  const pension = (_isSocialInsExemptFixed && !piContract?.is_virtual || _insPensionOffF || _isDailyUnder8F) ? 0 : gv('pi-pension-fixed');
  const health  = (_isSocialInsExemptFixed && !piContract?.is_virtual || _isShortHourFixed || _insHealthOffF || _isDailyUnder8F) ? 0 : gv('pi-health-fixed');
  const ltCare  = (_isSocialInsExemptFixed && !piContract?.is_virtual || _isShortHourFixed || _insHealthOffF || _isDailyUnder8F) ? 0 : gv('pi-ltcare-fixed');
  const empIns  = (_isSocialInsExemptFixed || _insEmployOffF) ? 0 : gv('pi-employ-fixed');
  const dependents=_getPITaxDependents();
  // 소득세: 일용직=원천징수 특례(일당-15만)×6%·소액부징수, 그 외=간이세액표
  const _isDailyTaxF = piContract?.contract_type === CONTRACT_TYPE.DAILY;
  let taxResult;
  if(_isDailyTaxF && _piWorkDaysF > 0 && gross > 0){
    const _dailyTaxF = _calcDailyIncomeTax(gross / _piWorkDaysF);
    taxResult = {
      incomeTax: _dailyTaxF.incomeTax * _piWorkDaysF,
      localTax:  _dailyTaxF.localTax  * _piWorkDaysF,
      fromTable: false, usedYear: null
    };
  } else {
    taxResult = _calcIncomeTax(std, dependents);
  }
  const incomeTax = taxResult.incomeTax;
  const localTax = taxResult.localTax;
  const yearEnd=gv('pi-yearend'), healthAdj=0, healthAdjRetro=gv('pi-health-adj-retro');
  const healthAdjYearend=gv('pi-health-adj-yearend'), ltcareAdjYearend=gv('pi-ltcare-adj-yearend');
  const pensionRetro=gv('pi-national-pension-retro'), ltcareAdj=gv('pi-ltcare-adj'), empinsAdj=gv('pi-empins-adj');
  const advance=gv('pi-advance');
  const totalDed=pension+health+ltCare+empIns+incomeTax+localTax+yearEnd+healthAdj+healthAdjRetro+healthAdjYearend+ltcareAdjYearend
    +pensionRetro+ltcareAdj+empinsAdj+advance;
  const net=gross-totalDed;
  document.getElementById('pi-ded-detail-fixed').innerHTML=`
    <div style="display:flex;justify-content:space-between"><span style="color:#888">소득세 (부양가족 ${dependents}인, 자동${taxResult.fromTable?' · '+taxResult.usedYear+'년 간이세액표':(_isDailyTaxF?' · 일용 원천징수 (일당-15만)×6%':'')})</span><span>${won(incomeTax)}</span></div>
    <div style="display:flex;justify-content:space-between"><span style="color:#888">주민세 (소득세×10%, 자동)</span><span>${won(localTax)}</span></div>
    ${pensionRetro ? `<div style="display:flex;justify-content:space-between"><span style="color:#888">국민연금 소급분</span><span>${won(pensionRetro)}</span></div>` : ''}
    ${ltcareAdj ? `<div style="display:flex;justify-content:space-between"><span style="color:#888">장기요양보험 정산</span><span>${won(ltcareAdj)}</span></div>` : ''}
    ${empinsAdj ? `<div style="display:flex;justify-content:space-between"><span style="color:#888">고용보험 정산</span><span>${won(empinsAdj)}</span></div>` : ''}`;
  _piFinalize(gross,std,incomeTax,localTax,health,ltCare,pension,empIns,totalDed,net,yearEnd,healthAdj,healthAdjRetro,healthAdjYearend,ltcareAdjYearend,advance);
}

function _piFinalize(gross,std,incomeTax,localTax,health,ltCare,pension,empIns,totalDed,net,yearEnd,healthAdj,healthAdjRetro,healthAdjYearend,ltcareAdjYearend,advance){
  const updateAmounts=(g,d,n)=>{ document.getElementById(g).textContent=won(gross); document.getElementById(d).textContent=won(totalDed); document.getElementById(n).textContent=won(net); };
  updateAmounts('pi-gross-disp2','pi-ded-disp2','pi-net-disp2');
  // ── 총 보수월액(과세기준) 표시 ──
  const _stdDisp = document.getElementById('pi-std-monthly-disp');
  if (_stdDisp) _stdDisp.value = won(std);
  // ── 지급 열 하단: 총 지급액(정기+비정기 합산) · 총 보수월액(과세기준) ──
  const _gtEl = document.getElementById('pi-gross-total-disp');
  if (_gtEl) _gtEl.textContent = won(gross);
  const _stTotalEl = document.getElementById('pi-std-monthly-total-disp');
  if (_stTotalEl) _stTotalEl.textContent = won(std);
  // ── 연장·야간·휴일근로수당 합산 (고정 + 추가 − 차감 — 2026-09-17) ──
  const _amt = id => { const el = document.getElementById(id); if(!el) return 0; return parseFloat(String(el.value || el.textContent || '').replace(/[^0-9.\-]/g,'')) || 0; };
  const _fxK = piContract ? 1 : 0; // 계약 없으면 고정(근무시간표) 항목 제외
  const _comb = (fp, ap, as, dp) => _amt(fp) * _fxK + (_amt(ap) || _amt(as)) + _amt(dp);
  const _fmtComb = p => (p === 0 ? '0원' : won(p));
  const _cOtEl = document.getElementById('pi-ot-total-disp');
  if(_cOtEl) _cOtEl.value = _fmtComb(_comb('pi-fixed-ot-pay-disp', 'pi-ot-pay-disp', 'pi-ot-pay-disp-simple', 'pi-ded-ot-pay-disp'));
  const _cNtEl = document.getElementById('pi-night-total-disp');
  if(_cNtEl) _cNtEl.value = _fmtComb(_comb('pi-fixed-night-pay-disp', 'pi-night-pay-disp', 'pi-night-pay-disp-simple', 'pi-ded-night-pay-disp'));
  const _cHoEl = document.getElementById('pi-hol-total-disp');
  if(_cHoEl) _cHoEl.value = _fmtComb(_comb('pi-fixed-hol-pay-disp', 'pi-hol-pay-disp', 'pi-hol-pay-disp-simple', 'pi-ded-hol-pay-disp'));
  // ── 합산 시간 · 가산율 힌트 (레이블 아래 — 2026-09-17) ──
  const _combH = (fh, ah, dh) => Math.round((_amt(fh) * _fxK + _amt(ah) + _amt(dh)) * 10) / 10;
  // 무계약 인원: 가산 판별 생략 (2026-09-18)
  const _isSmallH = (piContract && piContract.is_virtual)
    ? false
    : ((typeof _piGetDecision === 'function') ? (_piGetDecision().isSmall) : false);
  const _setHint = (id, text, h) => { const el = document.getElementById(id); if(!el) return; el.textContent = text; el.classList.toggle('d-none', !(h > 0)); };
  const _hOt = _combH('pi-fixed-ot-hours-disp', 'pi-ot-hours', 'pi-ded-ot-hours-disp');
  _setHint('pi-ot-total-hint', `합산 ${_hOt.toFixed(1)}h · 가산 ×${_isSmallH ? '1.0' : '1.5'}`, _hOt);
  const _hNt = _combH('pi-fixed-night-hours-disp', 'pi-night-hours', 'pi-ded-night-hours-disp');
  _setHint('pi-night-total-hint', `합산 ${_hNt.toFixed(1)}h · 가산 ×${_isSmallH ? '0.0' : '0.5'}`, _hNt);
  const _hHo = _combH('pi-fixed-hol-hours-disp', 'pi-hol-hours', 'pi-ded-hol-hours-disp');
  _setHint('pi-hol-total-hint', `합산 ${_hHo.toFixed(1)}h · 가산 ${_isSmallH ? '×1.0' : '≤8h ×1.5 · >8h ×2.0'}`, _hHo);
  // ── 근태 차감 섹션 토글 ──
  const _attSec = document.getElementById('pi-attendance-deduction-section');
  if (_attSec) {
    const _dedOtVis   = document.getElementById('pi-ded-ot-row')?.style.display !== 'none';
    const _dedNightVis = document.getElementById('pi-ded-night-row')?.style.display !== 'none';
    const _dedHolVis   = document.getElementById('pi-ded-hol-row')?.style.display !== 'none';
    const _dedMainVis  = document.getElementById('pi-deduction-row')?.style.display !== 'none';
    _attSec.style.display = (_dedOtVis || _dedNightVis || _dedHolVis || _dedMainVis) ? '' : 'none';
  }
  const _pv=id=>parseFloat((document.getElementById(id)?.textContent||'').replace(/[^0-9]/g,'')||0);
  window._piCalc={gross,std,incomeTax,localTax,health,ltCare,pension,empIns,totalDed,net,
    otPay:   _pv('pi-ot-pay-disp')    || _pv('pi-ot-pay-disp-simple'),
    nightPay:_pv('pi-night-pay-disp') || _pv('pi-night-pay-disp-simple'),
    holPay:  _pv('pi-hol-pay-disp')   || _pv('pi-hol-pay-disp-simple')};
  // 모든 계산 완료 후 원상복구/초기화 버튼 상태 갱신
  // (calcPI가 pi-std-pay 등을 자동계산·갱신하므로, 이벤트 위임만으로는 최신 폼 상태를 반영 못할 수 있음)
  // 신규 모드: piEditPayrollId===null이어도 _checkPIRestoreBtn()이 내부에서 항상 활성 처리
  // 수정 모드: 스냅샷 있을 때만 비교 (_checkPIRestoreBtn 내부에서 null 체크)
  _checkPIRestoreBtn();
}
// ─── 상시근로자 수 산정 및 5인 미만 사업장 자동 판정 ───
/**
 * 상시근로자 수 법적 산식 적용:
 *   상시근로자 수 = 1개월간 사용한 근로자의 총 연인원 ÷ 1개월간 사업장 가동 일수
 *
 * 5인 이상 판정 특례:
 *   위 결과가 5인 미만이더라도, 가동 일수의 50% 초과하는 날에 5인 이상이 근무하면
 *   5인 이상 사업장으로 간주.
 *
 * 가동 일수: 해당 월의 모든 날짜 중 1명 이상의 근로자가 근무한 날 수
 * 연인원: 각 가동일에 근무한 근로자 수의 합계
 * 근무 여부 판단: 각 근로자의 유효 계약(is_draft=false, is_voided_by_amend=false,
 *               status ∈ {활성,active,계약예정,서류미비})의 계약기간(contract_start~
 *               contract_end)에 해당 날짜가 포함되는지 여부로 판단.
 *               (실제 출근 기록 없으므로 계약 유효 = 근무로 간주)
 *
 * @param {string} coId  고객사 ID
 * @param {number} yr    급여 년도
 * @param {number} mo    급여 월
 * @returns {{ isSmall:boolean, headcount:number, operDays:number, totalPersonDays:number }}
 */
/**
 * 법정보호휴직 여부 확인: 당월 모든 근로일이 산재·육아·61~90일차 출산 등인지
 * → true이면 회사 지급분 없음 → 급여명세서 제외 대상
 */
function _checkPIProtectedLeave(empId, yr, mo){
  if (!empId || !yr || !mo) return false;
  const mStart = `${yr}-${String(mo).padStart(2,'0')}-01`;
  const mEnd = `${yr}-${String(mo).padStart(2,'0')}-${String(new Date(yr,mo,0).getDate()).padStart(2,'0')}`;
  // 월 근로일수 (주말 제외)
  const totalDays = new Date(yr, mo, 0).getDate();
  let workDays = 0;
  for (let d = 1; d <= totalDays; d++) {
    const dow = new Date(yr, mo-1, d).getDay();
    if (dow !== 0 && dow !== 6) workDays++;
  }
  const PROTECTED = new Set(['industrial','childcare_leave','maternity_paid','maternity_unpaid','paternity_paid']);
  let protectedDays = 0;
  try {
    const ledgers = (typeof window._atlLedgerCache !== 'undefined' ? window._atlLedgerCache : []).filter(l => l.employee_id === empId);
    ledgers.forEach(ledger => {
      try {
        const monthData = typeof ledger.month_data === 'string' ? JSON.parse(ledger.month_data) : (ledger.month_data || []);
        monthData.forEach(entry => {
          if (entry.type !== 'absent') return;
          if (!PROTECTED.has(entry.absentType || '')) return;
          // 출산 1~60일차는 회사 차액 보충 있음 → 제외 대상 아님
          if (entry.absentType === 'maternity_paid' && entry.dayNumber > 0 && entry.dayNumber <= 60) return;
          const dates = typeof _atlExpandDateRange === 'function'
            ? _atlExpandDateRange(entry.date, entry.dateTo || '') : [entry.date];
          dates.forEach(dt => { if (dt >= mStart && dt <= mEnd) protectedDays++; });
        });
      } catch(e) {}
    });
  } catch(e) {}
  return protectedDays >= workDays && workDays > 0;
}

/** 법정보호휴직 사유 문자열 반환 (UI 힌트용) */
function _getPIProtectedLeaveReason(empId, yr, mo){
  const mStart = `${yr}-${String(mo).padStart(2,'0')}-01`;
  const mEnd = `${yr}-${String(mo).padStart(2,'0')}-${String(new Date(yr,mo,0).getDate()).padStart(2,'0')}`;
  const labels = { industrial:'산재(근로복지공단)', childcare_leave:'육아휴직(고용보험)', maternity_paid:'출산휴가(고용보험)', maternity_unpaid:'출산(무급)', paternity_paid:'배우자출산(고용보험)' };
  const found = new Set();
  try {
    const ledgers = (typeof window._atlLedgerCache !== 'undefined' ? window._atlLedgerCache : []).filter(l => l.employee_id === empId);
    ledgers.forEach(ledger => {
      try {
        const monthData = typeof ledger.month_data === 'string' ? JSON.parse(ledger.month_data) : (ledger.month_data || []);
        monthData.forEach(entry => {
          if (entry.type !== 'absent') return;
          const t = entry.absentType || '';
          if (!labels[t]) return;
          if (t === 'maternity_paid' && entry.dayNumber > 0 && entry.dayNumber <= 60) return;
          const dates = typeof _atlExpandDateRange === 'function'
            ? _atlExpandDateRange(entry.date, entry.dateTo || '') : [entry.date];
          if (dates.some(dt => dt >= mStart && dt <= mEnd)) found.add(labels[t]);
        });
      } catch(e) {}
    });
  } catch(e) {}
  return found.size > 0 ? [...found].join(', ') : '법정보호휴직';
}

/** 법정보호휴직 상세 정보 (배너 표시용) */
function _getPIProtectedLeaveDetail(empId, yr, mo){
  const mStart = `${yr}-${String(mo).padStart(2,'0')}-01`;
  const mEnd = `${yr}-${String(mo).padStart(2,'0')}-${String(new Date(yr,mo,0).getDate()).padStart(2,'0')}`;
  const labels = { industrial:'산재(근로복지공단)', childcare_leave:'육아휴직(고용보험)', maternity_paid:'출산휴가(고용보험)', maternity_unpaid:'출산(무급)', paternity_paid:'배우자출산(고용보험)' };
  const types = new Set();
  let dateFrom = '', dateTo = '';
  try {
    const ledgers = (typeof window._atlLedgerCache !== 'undefined' ? window._atlLedgerCache : []).filter(l => l.employee_id === empId);
    ledgers.forEach(ledger => {
      try {
        const monthData = typeof ledger.month_data === 'string' ? JSON.parse(ledger.month_data) : (ledger.month_data || []);
        monthData.forEach(entry => {
          if (entry.type !== 'absent') return;
          const t = entry.absentType || '';
          if (!labels[t]) return;
          if (t === 'maternity_paid' && entry.dayNumber > 0 && entry.dayNumber <= 60) return;
          const dates = typeof _atlExpandDateRange === 'function'
            ? _atlExpandDateRange(entry.date, entry.dateTo || '') : [entry.date];
          if (dates.some(dt => dt >= mStart && dt <= mEnd)) {
            types.add(labels[t]);
            if (!dateFrom || entry.date < dateFrom) dateFrom = entry.date;
            if (!dateTo || (entry.dateTo || entry.date) > dateTo) dateTo = entry.dateTo || entry.date;
          }
        });
      } catch(e) {}
    });
  } catch(e) {}
  return { hasLeave: types.size > 0, types: [...types], dateFrom, dateTo };
}

/** 법정보호휴직 기간을 제외한 실효 근로기간 계산 */
function _calcWorkingPeriodsExcludingLeave(ppStart, ppEnd, empId, yr, mo){
  if (!ppStart || !ppEnd) return [];
  const PROTECTED = new Set(['industrial','childcare_leave','maternity_paid','maternity_unpaid','paternity_paid']);
  // 보호휴직 날짜 Set 수집
  const leaveDates = new Set();
  try {
    const ledgers = (typeof window._atlLedgerCache !== 'undefined' ? window._atlLedgerCache : []).filter(l => l.employee_id === empId);
    ledgers.forEach(ledger => {
      try {
        const monthData = typeof ledger.month_data === 'string' ? JSON.parse(ledger.month_data) : (ledger.month_data || []);
        monthData.forEach(entry => {
          if (entry.type !== 'absent') return;
          if (!PROTECTED.has(entry.absentType || '')) return;
          if (entry.absentType === 'maternity_paid' && entry.dayNumber > 0 && entry.dayNumber <= 60) return;
          const dates = typeof _atlExpandDateRange === 'function'
            ? _atlExpandDateRange(entry.date, entry.dateTo || '') : [entry.date];
          dates.forEach(dt => { if (dt >= ppStart && dt <= ppEnd) leaveDates.add(dt); });
        });
      } catch(e) {}
    });
  } catch(e) {}
  if (leaveDates.size === 0) return [];

  // 근로일 범위 추출 (보호휴직일 제외한 연속 구간)
  const start = new Date(ppStart);
  const end = new Date(ppEnd);
  const ranges = [];
  let rangeStart = null;
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const ds = fmtLocalDate(d);
    const dow = d.getDay();
    const isWeekend = dow === 0 || dow === 6;
    if (!leaveDates.has(ds) && !isWeekend) {
      if (!rangeStart) rangeStart = ds;
    } else {
      if (rangeStart) {
        const prev = new Date(d); prev.setDate(prev.getDate() - 1);
        ranges.push(`${rangeStart}~${fmtLocalDate(prev)}`);
        rangeStart = null;
      }
    }
  }
  if (rangeStart) ranges.push(`${rangeStart}~${ppEnd}`);
  return ranges;
}

/**
 * 법정보호휴직 변경 시 급여 산정기간 필드 갱신
 */
function _refreshPIPayPeriodDisplay(){
  if (!piContract) return;
  const _ppEl = document.getElementById('pi-pay-period');
  if (!_ppEl) return;
  const _yr = parseInt(document.getElementById('pi-year')?.value);
  const _mo = parseInt(document.getElementById('pi-month')?.value);
  if (!_yr || !_mo) return;

  const _detailedLeave = _getPIProtectedLeaveDetail(piContract.employee_id || '', _yr, _mo);
  if (!_detailedLeave.hasLeave) return; // 보호휴직 없으면 기존 표시 유지

  // 현재 표시된 산정기간에서 원본 기간 추출 (첫 번째 구간 기준)
  const _curVal = _ppEl.value || '';
  const _firstRange = _curVal.split(',')[0].trim();
  if (!_firstRange.includes('~')) return;
  const _parts = _firstRange.split('~');
  const _ppStart = _parts[0].replace(/\./g, '-');
  const _ppEnd   = _parts[1].replace(/\./g, '-');

  const _workingRanges = _calcWorkingPeriodsExcludingLeave(
    _ppStart, _ppEnd, piContract.employee_id || '', _yr, _mo
  );
  if (_workingRanges.length > 0) {
    _ppEl.value = _workingRanges.join(', ');
  }
}

// ─── 5인 미만 사업장 판별 (premium_mode + 전월 근로실적) ───────────────
// 신규 판별식: 고객사 premium_mode 기준으로
//   'always' → 항상 법정 가산 (전월 근로실적 조회 생략)
//   'none'   → 직원의 급여지급일 기준 이전 1개월 근로실적(연인원÷가동일수, 시행령 제7조의2)으로
//              판별하며, 데이터 불완전/판별 결과에 따라 확인창(예=가산 미적용/아니오=가산 강제) 안내.
// ※ 이전의 기준월 유효 계약 기반 판별(_getPISmallFirmInfo)은 잘못된 방식이라 제거됨.

let _piPremiumDecision = null; // 캐시: { coId, empId, yr, mo, isSmall, mode, note, ...근로실적 }
let _piResolving = false;      // 동시 resolve 방지

/** 고객사 premium_mode 조회 ('always' 또는 'none'). */
function _piPremiumMode(coId){
  if(!coId) return 'none';
  const co = (allCompanies||[]).find(c => c.id === coId);
  return (co && co.premium_mode === 'always') ? 'always' : 'none';
}

/** 현재 컨텍스트(고객사·직원·년·월)에 해당하는 기본 판정 (결정 전/없음 폴백). */
function _piDefaultDecision(coId, empId, yr, mo){
  const always = _piPremiumMode(coId) === 'always';
  return {
    coId, empId, yr, mo,
    isSmall: !always,            // none(미결정)은 가산 미적용 기본, always는 가산 적용
    headcount: 0, operDays: 0, totalPersonDays: 0, daysOver5: 0,
    mode: always ? 'always' : 'none-default',
    note: always ? '가산 지급 사업장(설정) — 전월 근로실적 조회 생략'
                 : '가산 미적용(설정 기본값) — 전월 근로실적 확인 대기'
  };
}

/**
 * 현재 컨텍스트의 가산 적용 여부 판정을 반환.
 * 캐시가 현재 컨텍스트(고객사·직원·년·월)와 일치하면 그대로,
 * 아니면 기본값을 반환하고 백그라운드에서 _piResolvePremiumDecision() 를 1회 트리거한다.
 */
function _piGetDecision(){
  const coId = currentGlobalCompanyId;
  const yr   = parseInt(document.getElementById('pi-year')?.value)  || 0;
  const mo   = parseInt(document.getElementById('pi-month')?.value) || 0;
  const empId = document.getElementById('pi-employee')?.value || '';
  if(_piPremiumDecision && _piPremiumDecision.coId===coId
      && _piPremiumDecision.empId===empId
      && _piPremiumDecision.yr===yr && _piPremiumDecision.mo===mo){
    return _piPremiumDecision;
  }
  if(coId && empId && yr && mo && !_piResolving){
    _piResolving = true;
    _piResolvePremiumDecision(coId, empId, yr, mo)
      .catch(e => console.error('premium resolve error', e))
      .finally(() => { _piResolving = false; });
  }
  return _piDefaultDecision(coId, empId, yr, mo);
}

/** 법정 가산 배율 (고정급 산정용, contract-form의 _getLegalMultiplier 동형). */
function _piGetMult(){
  const d = _piGetDecision();
  return {
    overtime: d.isSmall ? 1.0 : 1.5,
    night:    d.isSmall ? 0.0 : 0.5,
    holiday_8h:      d.isSmall ? 1.0 : 1.5,
    holiday_8h_over: d.isSmall ? 1.0 : 2.0
  };
}

/**
 * 5인 미만 사업장 판별 전용 레이어 팝업 (시스템 메시지 미사용).
 * - mode 'progress': 스피너 + 프로그레스바 ("확인하는 중입니다...")
 * - mode 'confirm' : 메시지 + [예 · 가산 미적용] / [아니오 · 가산 적용]
 * - mode 'info'    : 메시지 + [확인]
 * 같은 팝업 안에서 프로그레스바가 사라지고 메시지·버튼으로 전환된다.
 */
function _piShowDialog(opts){
  // 공통 스타일 1회 주입
  if(!document.getElementById('pi-premium-dialog-style')){
    const st = document.createElement('style');
    st.id = 'pi-premium-dialog-style';
    st.textContent =
      '@keyframes piPremSpin{to{transform:rotate(360deg)}}' +
      '.pi-premium-btn{font-size:13.5px;font-weight:700;padding:9px 18px;border-radius:9px;border:1.5px solid #d1d5db;background:#fff;color:#374151;cursor:pointer;transition:all .15s;}' +
      '.pi-premium-btn:hover{background:#f3f4f6;}' +
      '.pi-premium-btn-primary{background:#4f46e5;border-color:#4f46e5;color:#fff;}' +
      '.pi-premium-btn-primary:hover{background:#4338ca;}' +
      '.pi-premium-btn-print{background:#334155;border-color:#1a1a2e;color:#fff;}' +
      '.pi-premium-btn-print:hover{background:#1a1a2e;border-color:#1a1a2e;}' +
      '.pi-premium-btn-danger{background:#dc2626;border-color:#dc2626;color:#fff;}' +
      '.pi-premium-btn-danger:hover{background:#b91c1c;border-color:#b91c1c;}';
    document.head.appendChild(st);
  }
  let wrap = document.getElementById('pi-premium-dialog');
  if(!opts){ if(wrap) wrap.remove(); return; } // 닫기
  if(!wrap){
    wrap = document.createElement('div');
    wrap.id = 'pi-premium-dialog';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:12000;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.5);';
    document.body.appendChild(wrap);
  }
  const isProgress = opts.mode === 'progress';
  const isConfirm  = opts.mode === 'confirm';
  const icon   = opts.icon || (isProgress ? 'fa-hourglass-half' : (isConfirm ? 'fa-triangle-exclamation' : 'fa-circle-check'));
  const title  = opts.title || '5인 미만 사업장 판별';
  const bodyHtml = isProgress
    ? '<div style="display:flex;flex-direction:column;align-items:center;gap:18px;padding:8px 4px;min-width:320px;">' +
        '<div style="width:56px;height:56px;border-radius:50%;border:4px solid #e2e8f0;border-top-color:#4f46e5;animation:piPremSpin 1s linear infinite;"></div>' +
        '<div style="width:100%;height:9px;border-radius:999px;background:#eef2f7;overflow:hidden;"><div id="pi-premium-progress-bar" style="height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#6366f1,#8b5cf6);transition:width .45s ease;"></div></div>' +
        '<div style="font-size:13.5px;color:#374151;text-align:center;line-height:1.7;">' + (opts.message || '5인 미만 사업장 해당 여부를 확인하는 중입니다.<br>잠시만 기다려주세요.') + '</div>' +
      '</div>'
    : '<div style="font-size:14px;color:#1f2937;line-height:1.85;text-align:left;white-space:pre-line;">' + (opts.message || '') + '</div>';
  const actionsHtml = isProgress
    ? ''
    : (isConfirm
        ? '<button class="pi-premium-btn pi-premium-btn-print" data-act="no">' + (opts.noText || '아니오 · 가산 적용') + '</button>' +
          '<button class="pi-premium-btn pi-premium-btn-danger" data-act="yes">' + (opts.yesText || '예 · 가산 미적용') + '</button>'
        : '<button class="pi-premium-btn pi-premium-btn-primary" data-act="ok">' + (opts.okText || '확인') + '</button>');
  wrap.innerHTML =
    '<div style="background:#fff;border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.28);width:460px;max-width:94vw;overflow:hidden;">' +
      '<div style="padding:18px 22px;background:linear-gradient(135deg,#f8fafc,#eef2ff);border-bottom:1px solid #e2e8f0;font-size:15px;font-weight:800;color:#1e293b;display:flex;align-items:center;gap:9px;">' +
        '<i class="fas ' + icon + '" style="color:#4f46e5;width:18px;text-align:center;"></i><span>' + title + '</span>' +
      '</div>' +
      '<div style="padding:26px 24px;display:flex;flex-direction:column;gap:12px;">' + bodyHtml + '</div>' +
      (actionsHtml ? '<div style="padding:14px 22px;border-top:1px solid #eef2f7;display:flex;justify-content:flex-end;gap:10px;">' + actionsHtml + '</div>' : '') +
    '</div>';
  wrap.querySelector('[data-act="yes"]')?.addEventListener('click', () => { _piShowDialog(null); if(opts.onYes) opts.onYes(); });
  wrap.querySelector('[data-act="no"]')?.addEventListener('click', () => { _piShowDialog(null); if(opts.onNo) opts.onNo(); });
  wrap.querySelector('[data-act="ok"]')?.addEventListener('click', () => { _piShowDialog(null); if(opts.onOk) opts.onOk(); });
  if(isProgress){
    const bar = document.getElementById('pi-premium-progress-bar');
    if(bar){ requestAnimationFrame(() => { requestAnimationFrame(() => { bar.style.width = '72%'; }); }); }
  }
}

/**
 * 참조월(직전 1개월)의 근로실적을 산출.
 * - 대상: 참조월에 유효 계약이 걸쳐있는 비대표 근로자 (인사대장 등록)
 * - 완전성: 모든 대상자의 확정 급여(is_draft=false) + 근태(month_data.dates) 입력 여부
 * - 상시근로자 = 연인원 ÷ 가동일수, 시행령 제7조의2 예외 법칙 적용
 * @returns {{complete,isSmall,headcount,operDays,totalPersonDays,daysOver5,eligibleCount,missingCount,missingNames,noEligible}}
 */
function _piComputeWorkRecord(coId, refYr, refMo, attRows){
  const NONE = { complete:false, isSmall:true, headcount:0, operDays:0, totalPersonDays:0, daysOver5:0, eligibleCount:0, missingCount:0, missingNames:[], noEligible:false };
  if(!coId || !refYr || !refMo) return NONE;

  const VALID_ST = new Set([
    CONTRACT_STATUS.ACTIVE,
    CONTRACT_STATUS.DOCS_INCOMPLETE,
    CONTRACT_STATUS.TERMINATE_PENDING,
    CONTRACT_STATUS.PENDING,
    CONTRACT_STATUS.RENEWAL_PENDING
  ]);
  const totalDays = new Date(refYr, refMo, 0).getDate();
  const refStart = refYr + '-' + String(refMo).padStart(2,'0') + '-01';
  const refEnd   = refYr + '-' + String(refMo).padStart(2,'0') + '-' + String(totalDays).padStart(2,'0');

  // 제외 대상 (대표자·등기임원·특수관계인)
  const coData = (allCompanies||[]).find(c => c.id === coId);
  let repNames = [];
  if(coData){
    try { const reps = typeof coData.representatives === 'string' ? JSON.parse(coData.representatives) : (coData.representatives || []); repNames = (Array.isArray(reps) ? reps : []).map(r => r.name).filter(Boolean); } catch(e){}
  }
  const execNames = (allExecutives||[]).filter(e => e.company_id === coId).map(e => e.name).filter(Boolean);
  const relNames  = (allRelatedParties||[]).filter(r => r.company_id === coId).map(r => r.name).filter(Boolean);
  const excludedNames = new Set([...repNames, ...execNames, ...relNames]);
  const repEmpIds = new Set(
    (allEmployees||[]).filter(e => e.company_id === coId && (e.is_representative || excludedNames.has(e.name))).map(e => e.id)
  );

  // 참조월에 유효 계약이 걸친 비대표 직원 (직원별 최신 계약 1건)
  const empContractMap = new Map();
  (allContracts||[])
    .filter(c => c.company_id === coId && !c.is_draft && !c.is_voided_by_amend && VALID_ST.has(c.status) && !repEmpIds.has(c.employee_id))
    .sort((a,b)=>(b.contract_start||'').localeCompare(a.contract_start||''))
    .forEach(c => {
      if(empContractMap.has(c.employee_id)) return;
      let cs = c.contract_start || refStart;
      let ce = (c.status === CONTRACT_STATUS.TERMINATE_PENDING ? c.terminate_date : c.contract_end) || refEnd;
      if(cs > refEnd) return;
      if(ce && ce < refStart) return;
      empContractMap.set(c.employee_id, { contract:c, name:(allEmployees||[]).find(e=>e.id===c.employee_id)?.name || '?' });
    });

  // 확정 급여 맵 (참조월)
  const payByEmp = new Map();
  (allPayrolls||[]).forEach(p => {
    if(p.company_id === coId && !p.is_draft && p.pay_year === refYr && p.pay_month === refMo) payByEmp.set(p.employee_id, p);
  });

  // 근태 맵 (참조월 month_data)
  const attByEmp = new Map();
  (attRows||[]).forEach(a => {
    if(a.year === refYr) attByEmp.set(a.employee_id, a);
  });

  const dayWorkers = new Array(totalDays+1).fill(0);
  let eligibleCount = 0, missingCount = 0;
  const missingNames = [];
  empContractMap.forEach((rec) => {
    eligibleCount++;
    const hasPay = payByEmp.has(rec.contract.employee_id);
    let hasAtt = false, datesStr = '';
    const att = attByEmp.get(rec.contract.employee_id);
    if(att && att.month_data){
      try {
        const md = typeof att.month_data === 'string' ? JSON.parse(att.month_data) : (att.month_data || []);
        const row = (Array.isArray(md) ? md : []).find(r => Number(r.month) === refMo);
        if(row && row.dates){ datesStr = String(row.dates); hasAtt = datesStr.split(',').map(s=>s.trim()).filter(Boolean).length > 0; }
      } catch(e){}
    }
    if(!hasPay || !hasAtt){ missingCount++; missingNames.push(rec.name); }
    (datesStr||'').split(',')
      .map(s => parseInt(s.trim(), 10))
      .filter(n => !isNaN(n) && n >= 1 && n <= totalDays)
      .forEach(d => { dayWorkers[d]++; });
  });

  const noEligible = eligibleCount === 0;
  const complete = !noEligible && missingCount === 0;

  let operDays = 0, totalPersonDays = 0, daysOver5 = 0;
  for(let d = 1; d <= totalDays; d++){
    if(dayWorkers[d] > 0){ operDays++; totalPersonDays += dayWorkers[d]; if(dayWorkers[d] >= 5) daysOver5++; }
  }

  let isSmall = false;
  if(complete && operDays > 0){
    const headcount = totalPersonDays / operDays;
    const daysUnder5 = operDays - daysOver5;
    const specialOver5 = daysOver5 > operDays / 2;
    const specialUnder5 = headcount >= 5 && daysUnder5 > operDays / 2;
    isSmall = specialUnder5 ? true : (headcount < 5 && !specialOver5);
  }

  return {
    complete, isSmall,
    headcount: operDays > 0 ? (totalPersonDays / operDays) : 0,
    operDays, totalPersonDays, daysOver5,
    eligibleCount, missingCount, missingNames: missingNames.slice(0,5), noEligible
  };
}

/**
 * 직원별 가산 적용 여부를 확인·결정하고 _piPremiumDecision 캐시에 저장.
 * (고객사 premium_mode='none' 인 경우만 전월 근로실적 조회/확인창 수행)
 */
async function _piResolvePremiumDecision(coId, empId, yr, mo){
  if(!coId || !empId || !yr || !mo) return;
  if(_piPremiumMode(coId) === 'always'){
    _piPremiumDecision = { coId, empId, yr, mo, isSmall:false, headcount:0, operDays:0, totalPersonDays:0, daysOver5:0, mode:'always', note:'가산 지급 사업장(설정) — 전월 근로실적 조회 생략' };
    return;
  }

  // ① 레이어 팝업에서 프로그레스 표시 (시스템 메시지 미사용)
  _piShowDialog({ mode:'progress', message:'5인 미만 사업장 해당 여부를 확인하는 중입니다.<br>잠시만 기다려주세요.' });

  // ② 참조월 = 급여지급일 기준 직전 1개월 (급여 산정월의 전월)
  const refYr = mo === 1 ? yr - 1 : yr;
  const refMo = mo === 1 ? 12 : mo - 1;

  let attRows = [];
  try {
    if(typeof window._atlLedgerCache !== 'undefined' && Array.isArray(window._atlLedgerCache) && window._atlLedgerCache.length > 0){
      attRows = window._atlLedgerCache;
    } else {
      const res = await fetch(`../tables/attendance_ledger?company_id=${coId}&limit=1000`);
      if(res.ok){ const j = await res.json(); attRows = j.data || j || []; }
    }
  } catch(e){ attRows = []; }

  // ③ 판별 계산
  const wr = _piComputeWorkRecord(coId, refYr, refMo, attRows);

  // ④ 같은 팝업 안에서 프로그레스바 100% → 메시지·버튼으로 전환
  const bar = document.getElementById('pi-premium-progress-bar');
  if(bar) bar.style.width = '100%';
  await new Promise(r => setTimeout(r, 180)); // 완료 상태 잠시 노출 후 전환

  const _finish = (decision) => {
    _piPremiumDecision = decision;
    _piShowDialog(null);
    _updatePISmallFirmBadge(decision, yr, mo);
    if(typeof calcPI === 'function') calcPI();
  };

  if(wr.noEligible || !wr.complete){
    // 데이터 부족 → 확인 (예=가산 미적용 / 아니오=가산 강제)
    _piShowDialog({
      mode:'confirm', icon:'fa-circle-info', title:'데이터 부족 안내',
      message:'전월 근로실적 데이터가 부족하여 5인 미만 사업장 판별이 어렵습니다.\n<strong>5인 미만 사업장</strong><span style="color:#dc2626;">(가산 미적용 대상)</span>이 맞습니까?',
      yesText:'예 · 가산 미적용', noText:'아니오 · 가산 적용',
      onYes:()=> _finish({ ...wr, coId, empId, yr, mo, isSmall:true, mode:'data-insufficient-yes', note:'데이터 부족 → 가산 미적용(확인)' }),
      onNo: ()=> _finish({ ...wr, coId, empId, yr, mo, isSmall:false, mode:'forced', note:'데이터 부족 → 가산 적용(강제)' })
    });
  } else if(!wr.isSmall){
    // 5인 이상 자동 판별 → 가산 적용 안내 (팝업 내 확인)
    _piShowDialog({
      mode:'info', icon:'fa-circle-check', title:'5인 미만 사업장 판별',
      message:'전월 근로실적 기준 5인 이상 사업장으로 판별되어 가산이 적용됩니다.',
      okText:'확인',
      onOk:()=> _finish({ ...wr, coId, empId, yr, mo, isSmall:false, mode:'auto5', note:'전월 근로실적 5인 이상 → 가산 적용' })
    });
  } else {
    // 5인 미만 판별 → 확인 (예=가산 미적용 / 아니오=판별 무시·가산 강제)
    _piShowDialog({
      mode:'confirm', icon:'fa-triangle-exclamation', title:'5인 미만 사업장 판별',
      message:'시스템에 등록된 이전 1개월간의 사업장 총 근로실적은 5인 미만 사업장으로 판별됩니다.\n시스템에 등록되지 않은 정보가 있을 경우 오계산이 발생할 수 있습니다.\n<strong>5인 미만 사업장</strong><span style="color:#dc2626;">(가산 미적용)</span> 적용대상이 맞습니까?',
      yesText:'예 · 가산 미적용', noText:'아니오 · 가산 적용',
      onYes:()=> _finish({ ...wr, coId, empId, yr, mo, isSmall:true, mode:'small-yes', note:'5인 미만(확인) → 가산 미적용' }),
      onNo: ()=> _finish({ ...wr, coId, empId, yr, mo, isSmall:false, mode:'forced', note:'5인 미만 판별 무시 → 가산 적용(강제)' })
    });
  }
}

/**
 * 5인 미만 판정 결과를 #pi-small-firm-badge 배지에 반영.
 * calcPI() / calcPIWorkActual() 양쪽에서 공통 호출.
 * @param {Object} sfInfo  _getPISmallFirmInfo() 반환값
 * @param {number} yr      급여 연도
 * @param {number} mo      급여 월
 */
function _updatePISmallFirmBadge(sfInfo, yr, mo){
  const badge = document.getElementById('pi-small-firm-badge');
  if(!badge) return;
  // 무계약 인원(대표자·등기임원·특수관계인): 가산 적용 대상 아님 → 배지 숨김 (2026-09-18)
  if(piContract && piContract.is_virtual){
    badge.style.display = 'none';
    return;
  }
  if(!yr || !mo || !sfInfo){
    badge.style.display = 'none';
    return;
  }
  const { isSmall, mode } = sfInfo;

  // 적용기준 3분류 표기 (직전 상시근로자 수 미표시 — 2026-09-17)
  let criteria = '5인 이상 가산 적용';
  let pillCls = 'pi-premium-pill';
  if(mode === 'always'){
    criteria = '가산 항시 적용';
  } else if(isSmall){
    criteria = '5인 미만 가산 미적용';
    pillCls  = 'pi-premium-pill small';
  }

  // 가산식 (간결 표기)
  const formula = isSmall
    ? '연장 ×1.0 · 야간 ×0.0 · 휴일 ×1.0'
    : '연장 ×1.5 · 야간 ×0.5 · 휴일 8h 이내 ×1.5 · 8h 초과 ×2.0';

  // 텍스트만 표시 (박스·뱃지 스타일 제거 — 2026-09-17)
  badge.className = '';
  badge.style.display = '';
  badge.innerHTML =
    '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
      '<span style="font-weight:600;color:#374151;">적용기준</span>' +
      '<span class="' + pillCls + '">' + criteria + '</span>' +
      '<span style="color:#6b7280;">가산식:</span>' +
      '<span style="color:#374151;font-size:10.5px;">' + formula + '</span>' +
    '</div>';
}

// ─── 주휴수당 자동계산 ───
/**
 * 출근일수(workDays) 기반 주휴수당 계산.
 * 계약서의 work_days_per_week, work_hours_per_day, hourly_wage 사용.
 *
 * 규칙:
 *  - 일용직: 주휴수당 없음 (0)
 *  - 1주 소정근로시간 < 15h: 주휴수당 없음 (0)
 *  - 주 5일(소정근로시간 40h 이상): 8h × 시급 / 주 × 주수
 *  - 주 5일 미만(15h ≤ 총근로시간 < 40h): (1주 총근로시간 ÷ 5) × 시급 / 주 × 주수
 *
 * 주수 산정: workDays ÷ dpw  (나머지 < dpw이면 해당 주는 결근 간주 → floor)
 *
 * @returns {{ pay: number, desc: string }}
 */
function calcWeeklyHolidayPay(){
  const el   = document.getElementById('pi-weekly-hol');            // hidden input (DB 저장·calcPI용)
  const disp = document.getElementById('pi-weekly-hol-full-disp'); // 패널 표시 input (만근 기준)
  const desc = document.getElementById('pi-weekly-hol-desc'); // 산출내역 텍스트

  const _setAll = (pay, dText) => {
    if(el)   setAmountVal('pi-weekly-hol', pay);
    if(disp) disp.value = won(pay);
    if(desc) desc.textContent = dText;
  };

  if(!piContract){
    _setAll(0, '');
    return { pay: 0, desc: '', retroBrokenWeeks: 0, retroHolidayOverpay: 0 };
  }
  // 무계약 인원(대표자·등기임원·특수관계인): 주휴수당 미발생 (2026-09-18)
  if(piContract.is_virtual){
    _setAll(0, '');
    return { pay: 0, desc: '', retroBrokenWeeks: 0, retroHolidayOverpay: 0 };
  }

  const isDaily = piContract.contract_type === CONTRACT_TYPE.DAILY;
  // 수습 시급: 통상시급 × 수습비율 (2026-09-01 규칙)
  let hw = _piProbHourly();
  const hpd       = parseFloat(piContract.work_hours_per_day)|| 8;   // 일 소정근로시간
  // 일용직: work_days_per_week 없으면 실제 근로일 기준으로 추정 (기본 5일)
  const dpw       = isDaily
    ? (parseFloat(piContract.work_days_per_week) || 5)
    : (parseFloat(piContract.work_days_per_week) || 5);
  const weeklyH   = hpd * dpw;                                         // 1주 소정근로시간
  const workDays  = parseFloat(document.getElementById('pi-work-days')?.value || 0) || 0;

  // 15시간 미만 단시간: 주휴수당 없음
  if(weeklyH < 15){
    const d = `주 소정 ${weeklyH}h < 15h → 주휴 없음`;
    _setAll(0, d);
    return { pay: 0, desc: d };
  }

  // ── 주 단위 완전근무 검증: 각 주의 소정근로일을 모두 출근한 주만 주휴수당 발생 ──
  // 무단결근·무급병가·생리·가족돌봄 등 무급 휴가가 하루라도 있는 주는 주휴 미발생
  // 산재·육아휴직·출산휴가 등 국가/공단 지급분은 주휴 차감 대상에서 제외
  const _ppStart = document.getElementById('pi-pay-period-start')?.value || '';
  const _ppEnd   = document.getElementById('pi-pay-period-end')?.value   || '';

  // 무급 휴가일 집합 (주휴 차감 대상: unauthorized, sick_unpaid, menstrual, family_care, sick_paid)
  // ※ sick_paid(유급병가)도 근로제공 의무가 면제되므로 주휴 미발생 대상
  const _holidayDeductTypes = new Set(['unauthorized', 'sick_unpaid', 'menstrual', 'family_care', 'sick_paid']);
  // 사전승인 무급휴가(예비군 훈련·경조사 등): 주휴 전액 탈락이 아닌 나머지 소정근로일수·시간 비례 지급
  const _approvedUnpaidTypes = new Set(['approved_unpaid']);
  let _absentDatesForHoliday = new Set();            // 비승인 결근 (현행)
  let _retroAbsentDatesForHoliday = new Set();       // 비승인 결근 (소급, 주휴 과지급 환수용)
  let _approvedAbsentDatesForHoliday = new Set();    // 사전승인 무급휴가 (현행)
  let _retroApprovedAbsentDatesForHoliday = new Set(); // 사전승인 무급휴가 (소급)
  const _parseAbsentDataForHoliday = (dataEl, deductSet, approvedSet) => {
    try {
      const data = JSON.parse(dataEl?.value || '[]');
      data.forEach(d => {
        const expanded = (typeof _atlExpandDateRange === 'function')
          ? _atlExpandDateRange(d.date, d.dateTo || '')
          : [d.date];
        if (_holidayDeductTypes.has(d.type || 'unauthorized')) {
          expanded.forEach(dd => deductSet.add(dd));
        } else if (_approvedUnpaidTypes.has(d.type)) {
          expanded.forEach(dd => approvedSet.add(dd));
        }
      });
    } catch(e) {}
  };
  _parseAbsentDataForHoliday(document.getElementById('pi-absent-data'), _absentDatesForHoliday, _approvedAbsentDatesForHoliday);
  _parseAbsentDataForHoliday(document.getElementById('pi-retro-absent-data'), _retroAbsentDatesForHoliday, _retroApprovedAbsentDatesForHoliday);

  // ══ (법정 휴일 보호) 법정공휴일·근로자의 날(5/1)은 유급 휴일 → 주휴 산정에서 결근으로 보지 않음 ══
  //    근거: 근로기준법 제55조 — 휴일은 소정근로일이 아니므로 개근 판정에 불리하게 작용하지 않음
  try {
    if(typeof getKoreanHolidays === 'function'){
      const _ppYears = new Set();
      if(_ppStart) _ppYears.add(parseInt(_ppStart.slice(0,4)));
      if(_ppEnd)   _ppYears.add(parseInt(_ppEnd.slice(0,4)));
      const _legalHolidaySet = new Set();
      _ppYears.forEach(_y => { try { (getKoreanHolidays(_y)||[]).forEach(_d => _legalHolidaySet.add(_d)); } catch(e){} });
      _legalHolidaySet.forEach(_d => {
        _absentDatesForHoliday.delete(_d);
        _retroAbsentDatesForHoliday.delete(_d);
        _approvedAbsentDatesForHoliday.delete(_d);
        _retroApprovedAbsentDatesForHoliday.delete(_d);
      });
    }
  } catch(e){}
  // 전체 집합 (현행+소급, 비승인+사전승인) → 주휴 산정용
  const _allAbsentDatesForHoliday = new Set([
    ..._absentDatesForHoliday, ..._retroAbsentDatesForHoliday,
    ..._approvedAbsentDatesForHoliday, ..._retroApprovedAbsentDatesForHoliday
  ]);
  const _allApprovedAbsentDatesForHoliday = new Set([
    ..._approvedAbsentDatesForHoliday, ..._retroApprovedAbsentDatesForHoliday
  ]);

  // ══════════════════════════════════════════════════════════════════════
  //  (신규) 연속 계약 주휴 — 이전 계약 마지막주 + 현 계약 첫주 합산 규정
  //  이전 계약이 현 계약 시작과 '같은 역주'에 종료된 연속 계약(일용직)인 경우,
  //  이전 계약 마지막주 근로시간 + 현 계약 첫주 근로시간 ≥ 15h 이고
  //  두 주의 근로일수를 모두 개근했으면 해당 주를 완전근무 주로 인정한다.
  //  (합산된 이전 계약 마지막주 근로시간·근로일수·개근 여부를 힌트로 표시)
  // ══════════════════════════════════════════════════════════════════════
  let _consec = null; // { weekStart, prevDays, currDays, totalDays, prevHours, currHours, totalHours, allAttended, prevCt }
  const _consecHint = document.getElementById('pi-weekly-hol-consec-hint');
  if(_consecHint) _consecHint.style.display = 'none';
  if(isDaily && piContract.contract_start && _ppStart && _ppEnd){
    try {
      // ── 직원의 주휴 차감 대상 결근일 전체 집합 (현재 산정기간 + 이전 산정기간 포함) ──
      //    근태 관리대장(attendance_ledger)의 모든 산정기간 데이터를 조회해 개근 여부를 확인한다.
      const _empAbsentSet = new Set(_allAbsentDatesForHoliday); // 현재 산정기간 결근 (폼 데이터)
      try {
        const _ledgers = (typeof window._atlLedgerCache !== 'undefined' ? window._atlLedgerCache : [])
          .filter(l => l.employee_id === piContract.employee_id);
        _ledgers.forEach(l => {
          let _entries = [];
          try { _entries = typeof l.month_data === 'string' ? JSON.parse(l.month_data) : (l.month_data || []); } catch(e){}
          (Array.isArray(_entries) ? _entries : []).forEach(e => {
            if(e.type !== 'absent') return;
            if(!_holidayDeductTypes.has(e.absentType || 'unauthorized')) return;
            const _expanded = (typeof _atlExpandDateRange === 'function')
              ? _atlExpandDateRange(e.date, e.dateTo || '') : [e.date];
            (Array.isArray(_expanded) ? _expanded : []).forEach(dd => _empAbsentSet.add(dd));
          });
        });
      } catch(e){ console.warn('[주휴] 근태 원장 결근 조회 오류:', e.message); }

      const _cStart = new Date(piContract.contract_start);
      const _perStart = new Date(_ppStart), _perEnd = new Date(_ppEnd);
      if(_cStart >= _perStart && _cStart <= _perEnd){
        // 현 계약 첫주(계약 시작일이 속한 역주)의 월요일 계산
        const _wStart = new Date(_cStart);
        const _cDow = _wStart.getDay() || 7; // 월=1 ... 일=7
        if(_cDow > 1) _wStart.setDate(_wStart.getDate() - (_cDow - 1));
        const _wEnd = new Date(_wStart); _wEnd.setDate(_wEnd.getDate() + 6);
        // 이전 계약: 같은 역주 종료 + 현 계약 시작 전 (연속) — 산정기간 이전 종료분도 포함
        const _prevCts = (allContracts||[]).filter(c =>
          c.employee_id === piContract.employee_id &&
          c.company_id === piContract.company_id &&
          !c.is_draft && !c.is_voided_by_amend &&
          c.contract_start && c.contract_end &&
          c.contract_end >= fmtLocalDate(_wStart) &&
          c.contract_end <= fmtLocalDate(_wEnd) &&
          c.contract_end < piContract.contract_start
        ).sort((a,b)=>(b.contract_end||'').localeCompare(a.contract_end||''));
        const _prevCt = _prevCts[0];
        if(_prevCt){
          const _prevEnd = new Date(_prevCt.contract_end);
          const _prevHpd = parseFloat(_prevCt.work_hours_per_day) || 8;
          const _prevDpw = parseFloat(_prevCt.work_days_per_week) || 5;
          // 이전 계약 마지막주 근로일수·결근 (역주 시작 ~ 이전 계약 종료일)
          // ※ 이전 산정기간 일자도 근태 관리대장 조회로 개근 여부 확인
          let _prevDays = 0, _prevAbsent = 0;
          for(let dd=0; dd<7; dd++){
            const _day = new Date(_wStart); _day.setDate(_day.getDate() + dd);
            if(_day > _prevEnd) break;
            const _dow = _day.getDay();
            const _isWD = _prevDpw >= 6 ? (_dow !== 0) : (_dow !== 0 && _dow !== 6);
            if(!_isWD) continue;
            _prevDays++;
            if(_empAbsentSet.has(fmtLocalDate(_day))) _prevAbsent++;
          }
          // 현 계약 첫주 근로일수·결근 (계약 시작일 ~ 역주 말, 산정기간 내)
          let _currDays = 0, _currAbsent = 0;
          for(let dd=0; dd<7; dd++){
            const _day = new Date(_wStart); _day.setDate(_day.getDate() + dd);
            if(_day < _cStart) continue;
            if(_day > _perEnd || _day > _wEnd) break;
            const _dow = _day.getDay();
            const _isWD = dpw >= 6 ? (_dow !== 0) : (_dow !== 0 && _dow !== 6);
            if(!_isWD) continue;
            _currDays++;
            if(_empAbsentSet.has(fmtLocalDate(_day))) _currAbsent++;
          }
          const _totalDays = _prevDays + _currDays;
          const _totalHours = _prevDays*_prevHpd + _currDays*hpd;
          const _allAttended = (_prevAbsent + _currAbsent) === 0;
          // 현 계약 첫주에 실제 근로일이 있어야 현재 산정기간 주휴로 합산 (현 계약 기여 0일이면 이전 월 귀속)
          if(_currDays > 0 && _totalDays > 0 && _totalHours >= 15 && _allAttended){
            _consec = {
              weekStart: fmtLocalDate(_wStart), prevCt: _prevCt,
              prevDays: _prevDays, currDays: _currDays, totalDays: _totalDays,
              prevHours: _prevDays*_prevHpd, currHours: _currDays*hpd, totalHours: _totalHours,
              allAttended: _allAttended
            };
          }
        }
      }
    } catch(e){ console.warn('[주휴] 연속 계약 판정 오류:', e.message); }
  }

  let fullWeeks = 0;
  let partialWeekRatio = 0; // 사전승인 무급휴가 주의 비례 주휴 (소수 비율 누적)
  let retroBrokenWeeks = 0; // 소급 결근으로 주휴가 깨진 주 수 (과지급 환수 대상)
  if (_ppStart && _ppEnd && dpw > 0) {
    // 주 단위 순회: 급여산정기간 내 각 역주(월~일)별 소정근로일 충족 여부 검사
    const _periodStart = new Date(_ppStart);
    const _periodEnd   = new Date(_ppEnd);
    // 첫 주의 월요일로 정렬 (ISO week 기준 월요일=1)
    let _weekStart = new Date(_periodStart);
    const _startDow = _weekStart.getDay() || 7; // 월=1 ... 일=7
    if (_startDow > 1) _weekStart.setDate(_weekStart.getDate() - (_startDow - 1)); // 지난 월요일로

    while (_weekStart <= _periodEnd) {
      // ── (신규) 연속 계약 주휴 인정 주: 이전 계약 마지막주 합산으로 완전근무 주로 인정 ──
      if(_consec && _consec.weekStart === fmtLocalDate(_weekStart)){
        fullWeeks++;
        _weekStart.setDate(_weekStart.getDate() + 7);
        continue;
      }
      let _weekWorkDays = 0, _weekAbsentDays = 0, _weekRetroAbsentDays = 0, _weekApprovedAbsent = 0;
      for (let d = 0; d < 7; d++) {
        const _day = new Date(_weekStart);
        _day.setDate(_day.getDate() + d);
        if (_day < _periodStart || _day > _periodEnd) continue; // 급여기간 밖

        const _dow = _day.getDay(); // 0=일 ... 6=토
        const _isWorkDay = dpw >= 6 ? (_dow !== 0) : (_dow !== 0 && _dow !== 6);
        if (!_isWorkDay) continue;

        _weekWorkDays++;
        const _dateStr = fmtLocalDate(_day);
        if (_allAbsentDatesForHoliday.has(_dateStr)) {
          _weekAbsentDays++;
          if (_allApprovedAbsentDatesForHoliday.has(_dateStr)) _weekApprovedAbsent++;
        }
        if (_retroAbsentDatesForHoliday.has(_dateStr)) _weekRetroAbsentDays++;
      }

      // 주의 소정근로일이 기준(주5일제=5일, 주6일제 이상=6일 — 일요일 휴무) 이상일 때 판정:
      //  - 무급 휴가 0일 → 완전근무 주 (fullWeeks++)
      //  - 사전승인 무급휴가만 있는 주 → 결근일 제외한 나머지 소정근로일수에 비례해 주휴 지급 (partialWeekRatio += 비율)
      //  - 비승인(무단·무급병가 등) 결근 있는 주 → 주휴 미발생 (전액 탈락)
      //  - 소급 비승인 결근으로 깨진 주 → 과지급 환수 (retroBrokenWeeks++)
      // ※ 주6일제 이상(dpw≥6)은 일요일이 제외되므로 주당 소정근로일은 6일 — dpw=7일 때 dpw 기준으로 비교하면
      //   어떤 주도 충족하지 못해 주휴가 항상 미발생하는 버그 수정 (2026-09-15)
      const _weekDayTarget = dpw >= 6 ? 6 : dpw;
      if (_weekWorkDays >= _weekDayTarget) {
        const _nonApprovedCur = _weekAbsentDays - _weekApprovedAbsent - _weekRetroAbsentDays; // 비승인 결근(현행)
        if (_weekAbsentDays === 0) {
          fullWeeks++;
        } else if (_nonApprovedCur === 0 && _weekRetroAbsentDays === 0) {
          // 사전승인 무급휴가만 있는 주 → 나머지 소정근로일수 비례 (고용노동부 기준)
          partialWeekRatio += Math.max(0, (_weekWorkDays - _weekAbsentDays) / _weekWorkDays);
        } else if (_nonApprovedCur === 0 && _weekRetroAbsentDays > 0) {
          // 현행 비승인 결근 없음 + 소급 비승인 결근으로 깨진 주 → 과지급 환수
          retroBrokenWeeks++;
        }
        // else: 비승인 결근(현행) 있는 주 → 주휴 미발생
      }

      // 다음 주로 이동
      _weekStart.setDate(_weekStart.getDate() + 7);
    }
  } else {
    // 급여산정기간 정보 없으면 기존 월 단위 floor로 폴백 (주6일제 이상은 주당 6일 기준 — 2026-09-15)
    fullWeeks = Math.floor(workDays / (dpw >= 6 ? 6 : dpw));
  }

  let payPerWeek, formula;
  if(weeklyH >= 40){
    // 주 40h 이상(주 5일): 8h × 시급
    payPerWeek = Math.round(8 * hw);
    formula = `8h×${hw.toLocaleString()}원/h`;
  } else {
    // 단시간(15h ≤ 주XXh < 40h): (주간근로시간 ÷ 5) × 시급
    // 근거: 근로기준법 제18조 제3항 「단시간근로자 주휴 = (주소정근로시간÷40) × 8 × 시급」
    //   ⇒ weeklyH÷40×8 = weeklyH÷5 (수학적 동치) — 어느 식으로 계산해도 결과 동일
    const proH = weeklyH / 5;
    payPerWeek = Math.round(proH * hw);
    formula = `(${weeklyH}h÷5)×${hw.toLocaleString()}원/h=${Math.round(proH*10)/10}h×시급`;
  }

  const totalPay = Math.round(payPerWeek * fullWeeks + payPerWeek * partialWeekRatio);
  const retroHolidayOverpay = payPerWeek * retroBrokenWeeks; // 소급 결근으로 과지급된 주휴수당
  const _proportionalNote = partialWeekRatio > 0
    ? ` + ${Math.round(partialWeekRatio * 100) / 100}주(사전승인 무급휴가 비례)`
    : '';
  const d = (fullWeeks > 0 || partialWeekRatio > 0)
    ? `${formula} × ${fullWeeks}주${_proportionalNote} = ${totalPay.toLocaleString()}원`
    : `출근 ${workDays}일 → 완전한 주 없음 (미발생)`;
  const retroNote = retroBrokenWeeks > 0
    ? ` (소급 결근 ${retroBrokenWeeks}주분 과지급 ${won(retroHolidayOverpay)} 환수 필요)`
    : '';

  // ── 연속 계약 주휴 힌트 (이전 계약 마지막주 합산 근로시간·근로일수·개근 여부) ──
  let _consecNote = '';
  if(_consec){
    const _p = _consec.prevCt;
    const _prevPeriod = `${_p.contract_start} ~ ${_p.contract_end}`;
    _consecNote = ` / 연속 계약 주휴 1주 인정(이전 계약 ${_consec.prevDays}일·${_consec.prevHours}h + 현 계약 ${_consec.currDays}일·${_consec.currHours}h = ${_consec.totalDays}일·${_consec.totalHours}h·${_consec.allAttended ? '개근' : '결근'})`;
    if(_consecHint){
      _consecHint.textContent =
`[연속 계약 주휴 인정] ${_consec.weekStart} ~ 주
· 이전 계약(${_prevPeriod}) 마지막주 근로: ${_consec.prevDays}일 / ${_consec.prevHours}h
· 현 계약 첫주 근로: ${_consec.currDays}일 / ${_consec.currHours}h
· 합산: ${_consec.totalDays}일 / ${_consec.totalHours}h (15h 이상) · 개근 여부: ${_consec.allAttended ? '개근 ✓' : '결근'}
→ 완전근무 주 1주 인정 (주휴수당 지급)`;
      _consecHint.style.display = '';
    }
  }

  _setAll(totalPay, d + retroNote + _consecNote);
  return { pay: totalPay, desc: d, retroBrokenWeeks, retroHolidayOverpay };
}

// ─── 통상임금 지급유형 관리 ───
// 'fixed'=매월 정기지급(통상임금 포함), 'daily'=출근일수에 따름(통상임금 제외), ''=미선택
const _piPayTypes = { transport:'', meal:'', childcare:'', research:'', communication:'', fitness:'', self_dev:'', book:'', overseas:'' };
// loadPIContract() 실행 중 setPIPayType()의 calcPI() 중복 호출 방지 플래그
let _piContractLoading = false;

// ─── 차량교통비: 자가운전보조금(self_driving)만 사용 ───

/** JS field명(언더스코어) → HTML id용 하이픈 변환 헬퍼 */
function _piFieldToHtmlId(field){ return field.replace(/_/g, '-'); }

function setPIPayType(field, type){
  // 내부 상태만 갱신 (select·badge UI 요소 삭제됨)
  _piPayTypes[field] = type;
  // 지급유형 변경 시 std 재계산 (loadPIContract 실행 중에는 스킵 — 마지막에 일괄 calcPI 호출)
  if(!_piContractLoading) calcPI();
}

function _getPIPayTypeVal(field){
  // 'fixed'=통상임금 포함, 'daily'=제외, ''=미선택(저장 불가)
  return _piPayTypes[field] ?? '';
}

function _resetPIPayTypes(){
  ['transport','meal','childcare','research','communication','fitness','self_dev','book','overseas'].forEach(f=>{
    _piPayTypes[f] = '';
    setPIPayType(f, '');
  });
}

// ── 회사별 allowance_config 기반 급여 입력 항목 show/hide ──
// ※ 입력 순서: 통상임금(ordinaryGroup) 먼저 → 고정수당(fixedGroup) 나중
const _PI_OPT_ROWS = [
  // ── 통상임금 설정 그룹 ──
  { key:'site',          rowId:'pi-row-site' },
  { key:'position',      rowId:'pi-row-position' },
  { key:'skill',         rowId:'pi-row-skill' },
  { key:'license',       rowId:'pi-row-license' },
  { key:'hazard',        rowId:'pi-row-hazard' },
  { key:'remote_area',   rowId:'pi-row-remote-area' },
  { key:'regular_bonus', rowId:'pi-row-bonus' },
  // ── 고정수당 설정 그룹 (car/meal은 항상 노출, daily/receipt 시 비정기 이동만) ──
  { key:'car',           rowId:'pi-transport-row', ptField:'transport' },
  { key:'meal',          rowId:'pi-row-meal',      ptField:'meal' },
  { key:'childcare',     rowId:'pi-row-childcare', ptField:'childcare' },
  { key:'research',      rowId:'pi-row-research',      ptField:'research' },
  { key:'communication', rowId:'pi-row-communication', ptField:'communication' },
  { key:'fitness',       rowId:'pi-row-fitness',       ptField:'fitness' },
  { key:'self_dev',      rowId:'pi-row-self-dev',      ptField:'self_dev' },
  { key:'book',          rowId:'pi-row-book',           ptField:'book' },
  { key:'overseas',      rowId:'pi-row-overseas',       ptField:'overseas' },
];

/** 비정기 지급 섹션으로 이동하는 항목의 한글 레이블 */
const _PI_IRREGULAR_LABELS = {
  childcare:     '보육수당',
  car:           '차량지원비',
  meal:          '식대',
  research:      '연구활동비',
  communication: '통신비',
  fitness:       '체력증진비',
  self_dev:      '자기계발비',
  book:          '도서지원비',
  overseas:      '해외근무수당',
};

/**
 * _piPayTypes 현재 상태 기반으로 daily/receipt 항목을
 * 비정기 지급 섹션(#pi-irregular-dynamic-rows)으로 이동 렌더링.
 *
 * - cfg가 아닌 _piPayTypes를 기준으로 동작하므로
 *   loadPIContract / editPayroll 에서 setPIPayType 호출이 모두 끝난
 *   뒤에 1회 실행하면 항상 올바른 위치에 배치된다.
 * - 미체크 항목(row.style.display === 'none')은 이동 대상에서 제외.
 */
function _renderPIIrregularRows(){
  const container = document.getElementById('pi-irregular-dynamic-rows');
  if(!container) return;

  // 이전에 이동된 행을 모두 원래 자리(계약 내용 섹션)로 복원
  container.querySelectorAll('.pi-row[data-irregular-moved]').forEach(row => {
    // 뱃지 제거
    const oldBadge = row.querySelector('.pi-irreg-pt-badge');
    if(oldBadge) oldBadge.remove();
    // 일일수당 입력 UI 원상복구 (총액 input 다시 노출 — 2026-09-18)
    _removePIDailyRateUI(row);

    const originId = row.dataset.irregularOrigin;
    const anchor   = originId && document.getElementById(originId);
    if(anchor && anchor.parentNode){
      // 비과세 힌트 형제 요소가 함께 이동했다면 원위치로 복원 (2026-09-18)
      const _teHint = row.nextElementSibling;
      anchor.parentNode.insertBefore(row, anchor.nextSibling);
      if(_teHint && _teHint.id && _teHint.id.startsWith('pi-te-hint-'))
        anchor.parentNode.insertBefore(_teHint, row.nextSibling);
    }
    row.removeAttribute('data-irregular-moved');
    row.removeAttribute('data-irregular-origin');
  });

  // _piPayTypes 기준: daily(출근일수에 따름) 체크(노출) 항목을 비정기 섹션으로 이동
  // receipt(영수증 청구)는 급여 입력 제외 대상 → 이동·노출 없음 (2026-09-18)
  _PI_OPT_ROWS.forEach(({ rowId, ptField }) => {
    if(!ptField) return;                    // pay_type 없는 항목(site 등) 제외
    const pt = _piPayTypes[ptField] || '';
    if(pt !== 'daily') return;              // fixed/미선택은 정기 섹션 유지, receipt는 제외

    const row = document.getElementById(rowId);
    if(!row || row.style.display === 'none') return;  // 미체크(숨김) 항목 제외

    // 이전 형제 요소 id 를 anchor 로 기록 (복원용)
    const prevSib = row.previousElementSibling;
    row.dataset.irregularOrigin = prevSib?.id || '';
    row.dataset.irregularMoved  = '1';

    // 레이블 옆 뱃지 추가 (지급유형 표기)
    const label = row.querySelector('label');
    if(label && !label.querySelector('.pi-irreg-pt-badge')){
      const badgeText = pt === 'receipt' ? '영수증 청구' : '출근일수에 따름';
      const badge = document.createElement('span');
      badge.className = 'pi-irreg-pt-badge';
      badge.textContent = badgeText;
      badge.style.cssText = 'font-size:10px;font-weight:400;color:#6b7280;background:#f3f4f6;border-radius:4px;padding:1px 6px;margin-left:4px;vertical-align:middle;white-space:nowrap;';
      label.appendChild(badge);
    }

    // 비정기 지급 섹션으로 이동
    container.appendChild(row);
    // 비과세 힌트 형제 요소도 함께 이동 (2026-09-18)
    const _teHint2 = row.nextElementSibling;
    if(_teHint2 && _teHint2.id && _teHint2.id.startsWith('pi-te-hint-')) container.appendChild(_teHint2);
    row.style.display = '';  // 반드시 노출
    // 일일수당 입력 UI 적용 (근로일수 × 일일수당 = 지급액 자동계산 — 2026-09-18)
    const _amtEl2 = row.querySelector('input[data-amount]');
    if(_amtEl2) _applyPIDailyRateUI(row, _amtEl2.id);
  });

  // ── 커스텀 고정수당 항목: daily만 비정기 섹션으로 이동 (receipt는 급여 입력 제외 — 2026-09-18) ──
  document.querySelectorAll('.pi-custom-fixed-row').forEach(row => {
    const input = row.querySelector('input[data-paytype]');
    const pt = input?.dataset?.paytype || '';
    if(pt !== 'daily') return;
    if(row.style.display === 'none') return;

    const prevSib = row.previousElementSibling;
    row.dataset.irregularOrigin = prevSib?.id || '';
    row.dataset.irregularMoved = '1';

    const label = row.querySelector('label');
    if(label && !label.querySelector('.pi-irreg-pt-badge')){
      const badgeText = pt === 'receipt' ? '영수증 청구' : '출근일수에 따름';
      const badge = document.createElement('span');
      badge.className = 'pi-irreg-pt-badge';
      badge.textContent = badgeText;
      badge.style.cssText = 'font-size:10px;font-weight:400;color:#6b7280;background:#f3f4f6;border-radius:4px;padding:1px 6px;margin-left:4px;vertical-align:middle;white-space:nowrap;';
      label.appendChild(badge);
    }

    container.appendChild(row);
    row.style.display = '';
    // 일일수당 입력 UI 적용 (근로일수 × 일일수당 = 지급액 자동계산 — 2026-09-18)
    const _amtEl3 = row.querySelector('input[data-amount]');
    if(_amtEl3) _applyPIDailyRateUI(row, _amtEl3.id);
  });
}

// ── 출근일수에 따름(daily) 항목: 일일수당 입력 → 근로일수×일일수당 지급액 자동계산 (2026-09-18) ──
/**
 * daily 행에 일일수당 입력 UI를 적용한다. (2026-09-19 레이아웃 개편)
 * - 1줄: 항목명 + "출근일수에 따름" 뱃지 (기존 label 그대로 유지)
 * - 2줄: 일일수당[입력] × 근로일수[readonly] = 지급액[readonly 자동계산]
 * - 기존 총액 input은 display:none 처리하고 계산·저장용으로 유지 (calcPI·save 경로 불변)
 * - .pi-row-right 내부에 자녀수(dep-wrap) 등 다른 컨트롤이 있으면 남겨두고 금액 input만 숨김
 */
function _applyPIDailyRateUI(row, targetId){
  if(!row || !targetId) return;
  if(row.querySelector(`input[data-daily-rate][data-daily-target="${targetId}"]`)) return; // 이미 적용됨
  const amtEl = document.getElementById(targetId);
  if(!amtEl) return;
  amtEl.style.display = 'none'; // 총액 input은 hidden 유지
  // 금액 input만 있는 .pi-row-right는 통째로 숨김 (자녀수 등 다른 컨트롤이 있으면 유지)
  const wrap = amtEl.closest('.pi-row-right');
  if(wrap && wrap.children.length === 1) wrap.style.display = 'none';
  const label = row.querySelector('label');
  const ui = document.createElement('div');
  ui.className = 'pi-daily-ui';
  const rateId = `pi-daily-rate-${targetId}`;
  const daysId = `pi-daily-days-${targetId}`;
  const dispId = `pi-daily-amount-${targetId}`;
  const _lblStyle  = 'font-size:11px;color:#6b7280;white-space:nowrap;';
  const _roStyle   = 'width:64px;border:1px solid #d1d5db;border-radius:6px;padding:4px 8px;font-size:12.5px;font-family:inherit;text-align:right;background:#f1f5f9;color:#555;';
  const _amtRoStyle= 'width:120px;border:1px solid #d1d5db;border-radius:6px;padding:4px 8px;font-size:12.5px;font-family:inherit;text-align:right;background:#f1f5f9;color:#555;font-weight:600;';
  ui.innerHTML = `
    <span style="${_lblStyle}">일일수당</span>
    <input type="text" inputmode="numeric" id="${rateId}" placeholder="일당 금액"
      data-daily-rate data-daily-target="${targetId}" data-daily-days="${daysId}" data-daily-amount="${dispId}"
      style="width:110px;border:1px solid #d1d5db;border-radius:6px;padding:4px 8px;font-size:12.5px;font-family:inherit;text-align:right;color:#000;outline:none;"
      oninput="onPIDailyRateInput(this)" />
    <span style="font-size:12px;color:#9ca3af;">×</span>
    <span style="${_lblStyle}">근로일수</span>
    <input type="text" id="${daysId}" readonly tabindex="-1" style="${_roStyle}" />
    <span style="font-size:12px;color:#9ca3af;">=</span>
    <span style="${_lblStyle}">지급액</span>
    <input type="text" id="${dispId}" readonly tabindex="-1" style="${_amtRoStyle}" />
  `;
  // 한 줄 내려서 표시: 부모 행은 flex-wrap, UI는 폭 100%로 다음 줄 차지 + 우측 정렬 (2026-09-19)
  row.style.flexWrap = 'wrap';
  ui.style.cssText = 'display:flex;align-items:center;justify-content:flex-end;gap:5px;flex:1 1 100%;padding:2px 0 4px;';
  if(label && label.nextSibling) row.insertBefore(ui, label.nextSibling);
  else if(amtEl && amtEl.nextSibling) row.insertBefore(ui, amtEl.nextSibling); // 라벨 없는 행(기타수당)은 금액 input 옆
  else row.appendChild(ui);
  _syncPIDailyAmounts(); // 근로일수·지급액 readonly 필드 즉시 반영
}

/** daily 행의 일일수당 UI 제거 (총액 input 다시 노출) */
function _removePIDailyRateUI(row){
  if(!row) return;
  const ui = row.querySelector('.pi-daily-ui');
  if(ui){
    const rateEl = ui.querySelector('input[data-daily-rate]');
    if(rateEl){
      const targetId = rateEl.dataset.dailyTarget;
      const amtEl = targetId && document.getElementById(targetId);
      if(amtEl) amtEl.style.display = '';
      const wrap = amtEl && amtEl.closest('.pi-row-right');
      if(wrap && wrap.style.display === 'none' && wrap.children.length === 1) wrap.style.display = '';
    }
    ui.remove();
  }
  if(row.style.flexWrap === 'wrap') row.style.flexWrap = '';
}

/** 일일수당 입력 시: 숫자·원(원은 필드 내부 표기 — 2026-09-19) 포맷 후 지급액 갱신·재계산 */
function onPIDailyRateInput(el){
  const raw = (el.value || '').replace(/,/g,'').replace(/원$/,'').replace(/[^0-9.]/g,'');
  const num = parseFloat(raw) || 0;
  if(num > 0){
    const v = Math.round(num * 100) / 100;
    const formatted = v.toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '원';
    const selEnd = el.selectionEnd ?? formatted.length;
    const oldLen = el.value.length;
    el.value = formatted;
    const diff = formatted.length - oldLen;
    const cursorPos = Math.max(0, Math.min(selEnd + diff, formatted.length - 1));
    try{ el.setSelectionRange(cursorPos, cursorPos); }catch(e){}
  } else {
    el.value = '';
  }
  _syncPIDailyAmounts();
  calcPI();
}

/**
 * 근로일수(pi-work-days — 근태 자동계산) 기준으로 모든 daily 항목의 지급액 동기화.
 * - 일일수당 입력값 있으면: 지급액 = round(일일수당 × 근로일수)
 * - 일일수당 비어있고 저장 복원된 총액이 있으면: 일일수당 = 총액 ÷ 근로일수로 역산 초기화
 * - 근로일수·지급액 readonly 표시 필드 동시 갱신 (2026-09-19)
 */
function _syncPIDailyAmounts(){
  const _days = parseFloat(document.getElementById('pi-work-days')?.value || '0') || 0;
  document.querySelectorAll('input[data-daily-rate]').forEach(rateEl => {
    const amtEl  = document.getElementById(rateEl.dataset.dailyTarget);
    const daysEl = document.getElementById(rateEl.dataset.dailyDays);
    const dispEl = document.getElementById(rateEl.dataset.dailyAmount);
    if(!amtEl) return;
    const rateRaw = (rateEl.value || '').replace(/,/g,'').replace(/원$/,'').replace(/[^0-9.]/g,'');
    let rate = parseFloat(rateRaw) || 0;
    const amtSaved = parseInt((amtEl.value || '').replace(/[^0-9]/g,''), 10) || 0;
    if(daysEl) daysEl.value = _days > 0 ? _days + '일' : '';
    if(_days <= 0){
      // 근로일수 미확정: 저장값 보존 (초기화·무계약 대응)
      if(dispEl) dispEl.value = amtSaved > 0 ? won(amtSaved) : '';
      return;
    }
    // 저장값 복원 직후(rate 미입력): rate = 총액 ÷ 근로일수 역산 초기화 (원 단위 필드 내부 표기 — 2026-09-19)
    if(!(rate > 0) && amtSaved > 0){
      rate = parseFloat((amtSaved / _days).toFixed(2));
      if(rate > 0) rateEl.value = rate.toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '원';
    }
    const amt = rate > 0 ? Math.round(rate * _days) : 0;
    amtEl.value = amt > 0 ? String(amt) : '';
    if(dispEl) dispEl.value = amt > 0 ? won(amt) : '';
  });
}

/** 기타수당 항목 지급유형 변경: daily 전환 시 일일수당 UI 적용/해제 */
function onPIEtcPtChange(sel){
  const row = sel && sel.closest('.pi-etc-row');
  const amtEl = row ? row.querySelector('input[data-amount]') : null;
  if(amtEl){
    if(sel.value === 'daily') _applyPIDailyRateUI(row, amtEl.id);
    else _removePIDailyRateUI(row);
  }
  calcPI();
}

/**
 * 고객사 allowance_config 기반으로 옵셔널 항목 show/hide + pay_type 기본값 적용.
 *
 * - cfg 가 null/undefined 이거나 allowance_config 가 없는 구버전 고객사이면
 *   모든 옵셔널 항목을 숨김 처리한다 (체크된 항목만 노출 원칙).
 * - cfg 가 있으면 cfg[key] === true 인 항목만 노출.
 * - pay_type 이 daily/receipt 인 항목은 비정기 지급 섹션으로 이동.
 *
 * @param {object|null} cfg  allCompanies[*].allowance_config
 */
function applyPIAllowanceConfig(cfg){
  // 일용직: 통상임금·고정수당 항목 전체 숨김 (cfg 무시)
  const isPI_Daily = piContract && piContract.contract_type === CONTRACT_TYPE.DAILY;
  
  // ① 계약 내용 섹션 show/hide + pay_type 기본값 세팅
  _PI_OPT_ROWS.forEach(({ key, rowId, ptField }) => {
    const row = document.getElementById(rowId);
    // car, meal은 항상 노출 (기본값 checked)
    const isAlwaysVisible = (key === 'car' || key === 'meal');
    let visible = isPI_Daily ? false : (isAlwaysVisible || !!(cfg && cfg[key]));
    if(ptField){
      const defaultPt = (visible && !isPI_Daily)
        ? ((cfg && cfg[`${key}_pay_type`]) || 'fixed')
        : '';
      // 영수증 청구: 회사 복리후생비 처리 항목 → 급여 입력에서 제외 (2026-09-18)
      if(defaultPt === 'receipt') visible = false;
      setPIPayType(ptField, defaultPt);
      if(!visible && _piPayTypes[ptField] === 'receipt'){
        // 숨김 receipt 행의 잔재 금액 초기화 (지급총액 미반영)
        if(row) row.querySelectorAll('input[data-amount]').forEach(inp => { inp.value = ''; });
      }
    }
    if(row) row.style.display = visible ? '' : 'none';
  });
  // ② 사용자 정의 통상임금 항목 렌더링 (일용직 제외)
  if(!isPI_Daily) _renderPICustomOrdinaryRows(cfg);
  else {
    const container = document.getElementById(_PI_CUSTOM_ORD_CONTAINER);
    if(container){ container.style.display = 'none'; container.querySelectorAll('.pi-custom-ord-row').forEach(r => r.remove()); }
  }
  // ③ 사용자 정의 고정수당 항목 렌더링 (일용직 제외)
  if(!isPI_Daily) _renderPIFixedCustomRows(cfg);
  else {
    const container = document.getElementById(_PI_CUSTOM_FIXED_CONTAINER);
    if(container){ container.style.display = 'none'; container.querySelectorAll('.pi-custom-fixed-row').forEach(r => r.remove()); }
  }
  // ④ 영수증 청구 항목 완전 제외 재적용 (커스텀 고정수당 포함 — 2026-09-18)
  _hideReceiptPIRows();
  // ⑤ 비과세 항목 한도 힌트 갱신 (2026-09-18)
  _updatePITaxExemptHints();
}

// ── 영수증 청구(receipt) 항목: 회사 복리후생비 처리 → 급여 입력에서 완전 제외 (2026-09-18) ──
function _hideReceiptPIRows(cfg){
  _PI_OPT_ROWS.forEach(({ key, rowId, ptField }) => {
    if(!ptField) return;
    const isReceipt = _piPayTypes[ptField] === 'receipt'
      || (cfg && cfg[`${key}_pay_type`] === 'receipt');
    if(!isReceipt) return;
    const row = document.getElementById(rowId);
    if(!row) return;
    row.style.display = 'none';
    row.querySelectorAll('input[data-amount]').forEach(inp => { inp.value = ''; });
  });
  document.querySelectorAll('.pi-custom-fixed-row').forEach(row => {
    const ptInput = row.querySelector('input[data-paytype]');
    if((ptInput?.dataset?.paytype || '') !== 'receipt') return;
    row.style.display = 'none';
    const amtInput = row.querySelector('input[data-amount]');
    if(amtInput) amtInput.value = '';
  });
  _updatePITaxExemptHints(); // 숨김 행의 비과세 힌트 제거
}

// ── 급여 입력: 사용자 정의 통상임금 항목 ──
const _PI_CUSTOM_ORD_CONTAINER = 'pi-custom-ord-container';
let _piCustomOrdCount = 0;

function _renderPICustomOrdinaryRows(cfg){
  let container = document.getElementById(_PI_CUSTOM_ORD_CONTAINER);
  if(!container){
    const refRow = document.getElementById('pi-row-license');
    if(!refRow) return;
    container = document.createElement('div');
    container.id = _PI_CUSTOM_ORD_CONTAINER;
    refRow.parentNode.insertBefore(container, refRow.nextSibling);
  }
  container.querySelectorAll('.pi-custom-ord-row').forEach(r => r.remove());
  _piCustomOrdCount = 0;

  const items = (cfg && Array.isArray(cfg._custom_ordinary)) ? cfg._custom_ordinary : [];
  if(!items.length){ container.style.display = 'none'; return; }
  container.style.display = '';

  items.forEach(item => {
    if(!item || !item.name) return;
    const idx = _piCustomOrdCount++;
    const div = document.createElement('div');
    div.className = 'pi-row pi-custom-ord-row';
    div.id = `pi-row-custom-ord-${idx}`;
    div.style.display = '';
    div.innerHTML = `
      <label>${item.name.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</label>
      <input type="text" inputmode="numeric" id="pi-custom-ord-${idx}" data-amount oninput="onAmountInput(this,calcPI)" />
    `;
    container.appendChild(div);
  });
}

/** 급여 입력 → 커스텀 통상임금 값 수집 */
function _getPICustomOrdinaryValues(){
  const items = [];
  for(let i = 0; i < _piCustomOrdCount; i++){
    const nameEl = document.querySelector(`#pi-row-custom-ord-${i} label`);
    const amtEl  = document.getElementById(`pi-custom-ord-${i}`);
    const name = nameEl ? nameEl.textContent.trim() : '';
    const amount = (() => { const v=(amtEl?.value||'').replace(/[^\d]/g,''); return parseInt(v)||0; })();
    if(name) items.push({ name, amount });
  }
  return items;
}

// ── 급여 입력: 사용자 정의 고정수당 항목 ──
const _PI_CUSTOM_FIXED_CONTAINER = 'pi-custom-fixed-container';
let _piCustomFixedCount = 0;

function _renderPIFixedCustomRows(cfg){
  let container = document.getElementById(_PI_CUSTOM_FIXED_CONTAINER);
  if(!container){
    const ordContainer = document.getElementById(_PI_CUSTOM_ORD_CONTAINER);
    if(!ordContainer) return;
    container = document.createElement('div');
    container.id = _PI_CUSTOM_FIXED_CONTAINER;
    ordContainer.parentNode.insertBefore(container, ordContainer.nextSibling);
  }
  container.querySelectorAll('.pi-custom-fixed-row').forEach(r => r.remove());
  _piCustomFixedCount = 0;

  const items = (cfg && Array.isArray(cfg._custom_fixed)) ? cfg._custom_fixed : [];
  if(!items.length){ container.style.display = 'none'; return; }
  container.style.display = '';

  items.forEach(item => {
    if(!item || !item.name || !item.checked) return;
    const idx = _piCustomFixedCount++;
    const div = document.createElement('div');
    div.className = 'pi-row pi-custom-fixed-row';
    div.id = `pi-row-custom-fixed-${idx}`;
    div.style.display = '';
    const payType = item.pay_type || 'fixed';
    div.innerHTML = `
      <label>${item.name.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</label>
      <input type="text" inputmode="numeric" id="pi-custom-fixed-${idx}" data-amount
        oninput="onAmountInput(this,calcPI)" data-paytype="${payType}" />
    `;
    container.appendChild(div);
  });
}

/** 급여 입력 → 커스텀 고정수당 값 수집 */
function _getPIFixedCustomValues(){
  const items = [];
  for(let i = 0; i < _piCustomFixedCount; i++){
    const nameEl = document.querySelector(`#pi-row-custom-fixed-${i} label`);
    const amtEl  = document.getElementById(`pi-custom-fixed-${i}`);
    const name = nameEl ? nameEl.textContent.trim() : '';
    const amount = (() => { const v=(amtEl?.value||'').replace(/[^\d]/g,''); return parseInt(v)||0; })();
    const payType = amtEl?.dataset?.paytype || 'fixed';
    if(name) items.push({ name, amount, pay_type: payType });
  }
  return items;
}

// ── 기타수당 동적 항목 관리 ──
let _piEtcAllowanceIdx = 0;

function piAddEtcAllowanceItem(name = '', amount = '', payType = ''){
  const container = document.getElementById('pi-etc-allowance-container');
  if(!container) return;
  const idx = _piEtcAllowanceIdx++;
  const div = document.createElement('div');
  div.className = 'pi-row pi-etc-row pi-row-h-32';
  div.id = `pi-row-etc-${idx}`;
  div.style.display = '';
  div.innerHTML = `
    <input type="text" id="pi-etc-name-${idx}" class="pi-etc-name-input"
      placeholder="항목명" value="${name.replace(/"/g,'&quot;')}" maxlength="50" />
    <input type="text" inputmode="numeric" id="pi-etc-amount-${idx}" data-amount
      oninput="onAmountInput(this,calcPI)" placeholder="금액" value="${amount}" />
    <select id="pi-etc-pt-${idx}" class="pi-etc-pt-select" onchange="onPIEtcPtChange(this)">
      <option value="" ${!payType?'selected':''}>선택</option>
      <option value="daily" ${payType==='daily'?'selected':''}>출근일수에 따름</option>
      <option value="receipt" ${payType==='receipt'?'selected':''}>영수증 청구</option>
    </select>
    <button type="button" class="btn btn-sm btn-secondary" onclick="piRemoveEtcAllowanceItem(${idx})" title="삭제">
      <i class="fas fa-trash-alt"></i>
    </button>
  `;
  container.appendChild(div);
  // daily(출근일수에 따름)면 일일수당 입력 UI 적용 (근로일수×일일수당 — 2026-09-18)
  if(payType === 'daily') _applyPIDailyRateUI(div, `pi-etc-amount-${idx}`);
}

function piRemoveEtcAllowanceItem(idx){
  const row = document.getElementById(`pi-row-etc-${idx}`);
  if(row) row.remove();
  calcPI();
}

function _getPIEtcAllowanceItems(){
  const items = [];
  for(let i = 0; i < _piEtcAllowanceIdx; i++){
    const nameEl = document.getElementById(`pi-etc-name-${i}`);
    const amtEl  = document.getElementById(`pi-etc-amount-${i}`);
    const ptEl   = document.getElementById(`pi-etc-pt-${i}`);
    const name = (nameEl?.value || '').trim();
    if(!name) continue;
    const amount = (() => { const v=(amtEl?.value||'').replace(/[^\d]/g,''); return parseInt(v)||0; })();
    const payType = ptEl?.value || '';
    items.push({ name, amount, pay_type: payType });
  }
  return items;
}

function _restorePIEtcAllowanceItems(items){
  document.querySelectorAll('.pi-etc-row').forEach(r => r.remove());
  _piEtcAllowanceIdx = 0;
  if(Array.isArray(items)){
    items.forEach(item => piAddEtcAllowanceItem(item.name || '', item.amount || '', item.pay_type || ''));
  }
}

function _sumPIEtcAllowance(payTypeFilter){
  let sum = 0;
  for(let i = 0; i < _piEtcAllowanceIdx; i++){
    const amtEl = document.getElementById(`pi-etc-amount-${i}`);
    const ptEl  = document.getElementById(`pi-etc-pt-${i}`);
    const amount = (() => { const v=(amtEl?.value||'').replace(/[^\d]/g,''); return parseInt(v)||0; })();
    const pt = ptEl?.value || '';
    if(payTypeFilter === 'all' || pt === payTypeFilter || (payTypeFilter === 'taxable' && pt !== 'receipt')){
      sum += amount;
    }
  }
  return sum;
}

/** 급여 수정 모드: 저장된 커스텀 항목 값 복원 */
function _restorePICustomValues(p){
  if(!p) return;
  // 통상임금 커스텀
  try {
    const ordVals = typeof p.custom_ordinary_values === 'string' ? JSON.parse(p.custom_ordinary_values) : (p.custom_ordinary_values || []);
    if(Array.isArray(ordVals)){
      ordVals.forEach((item, i) => {
        const amtEl = document.getElementById(`pi-custom-ord-${i}`);
        if(amtEl && item.amount) amtEl.value = item.amount;
      });
    }
  } catch(e){}
  // 고정수당 커스텀
  try {
    const fixedVals = typeof p.custom_fixed_values === 'string' ? JSON.parse(p.custom_fixed_values) : (p.custom_fixed_values || []);
    if(Array.isArray(fixedVals)){
      fixedVals.forEach((item, i) => {
        const amtEl = document.getElementById(`pi-custom-fixed-${i}`);
        if(amtEl && item.amount) amtEl.value = item.amount;
      });
    }
  } catch(e){}
  // 기타수당 커스텀
  try {
    const etcVals = typeof p.etc_allowance_items === 'string' ? JSON.parse(p.etc_allowance_items) : (p.etc_allowance_items || []);
    if(Array.isArray(etcVals) && etcVals.length > 0 && typeof _restorePIEtcAllowanceItems === 'function'){
      _restorePIEtcAllowanceItems(etcVals);
    }
  } catch(e){}
}

/**
 * 급여 수정 모드에서 이미 값이 입력된 옵셔널 항목은
 * allowance_config 에 체크 여부와 무관하게 강제 노출.
 * applyPIAllowanceConfig() 호출 직후에 사용.
 *
 * @param {object} p  payroll 레코드 객체
 */
function _forceShowNonZeroPIRows(p){
  // key → 급여 레코드 필드명 매핑 (communication DB 필드는 communication_pay)
  const _fieldMap = {
    regular_bonus: ['bonus_pay'],          // 급여 레코드의 bonus_pay 필드
    site        : ['site_allowance'],
    position    : ['position_allowance'],
    skill       : ['skill_allowance'],
    license     : ['license_allowance'],
    hazard      : ['hazard_allowance'],
    remote_area : ['remote_area_allowance'],
    research    : ['research_allowance'],
    communication: ['communication_pay'],
    fitness     : ['fitness_allowance'],
    self_dev    : ['self_dev_allowance'],
    book        : ['book_allowance'],
    overseas    : ['overseas_allowance'],
    childcare   : ['childcare_allowance'],
  };
  _PI_OPT_ROWS.forEach(({ key, rowId, ptField }) => {
    // 영수증 청구(receipt) 항목은 급여 입력 제외 → 저장값이 있어도 노출 금지 (2026-09-18)
    if(ptField && _piPayTypes[ptField] === 'receipt') return;
    const fields = _fieldMap[key] || [];
    const hasValue = fields.some(f => Number(p[f] || 0) > 0);
    if(hasValue){
      const row = document.getElementById(rowId);
      if(row) row.style.display = '';
    }
  });
}

/**
 * 계약서 금액이 0(또는 미입력)인 정기지급(fixed) 옵셔널 항목을 숨김.
 * - 보육수당(childcare)은 매월 직접 입력 항목이므로 제외.
 * - daily/receipt 항목은 _renderPIIrregularRows()가 별도 처리하므로 제외.
 * - applyPIAllowanceConfig() + 계약서 값 세팅 이후, _renderPIIrregularRows() 이전에 호출.
 */
function _hideZeroContractPIRows(){
  if(!piContract || piContract.is_virtual) return;
  // key → 계약서(piContract) 필드명 매핑 (배열이면 앞에서부터 첫 0 초과 값 사용)
  const _ctFieldMap = {
    regular_bonus: ['regular_bonus'],
    site:          ['site_allowance'],
    position:      ['position_allowance'],
    skill:         ['skill_allowance'],
    license:       ['license_allowance'],
    hazard:        ['hazard_allowance'],
    remote_area:   ['remote_area_allowance'],
    research:      ['research_allowance'],
    communication: ['communication_allowance'],
    fitness:       ['fitness_allowance'],
    self_dev:      ['self_dev_allowance'],
    book:          ['book_allowance'],
    overseas:      ['overseas_allowance'],
    car:           ['self_driving_allowance', 'transportation_allowance', 'car_maintenance'],
    meal:          ['meal_allowance'],
  };
  _PI_OPT_ROWS.forEach(({ key, rowId, ptField }) => {
    if(key === 'childcare') return;  // 보육수당: 매월 직접 입력 — 제외
    const ctFields = _ctFieldMap[key];
    if(!ctFields) return;
    const ctAmt = ctFields.reduce((acc, f) => acc || parseFloat(piContract[f] || 0), 0);
    if(ctAmt > 0) return;  // 계약서 금액 있으면 그대로 표시
    // 계약서 금액 0 → 숨김 (단, daily/receipt 항목은 _renderPIIrregularRows가 처리)
    const pt = ptField ? (_piPayTypes[ptField] || '') : '';
    if(pt === 'daily' || pt === 'receipt') return;  // 비정기 항목은 건드리지 않음
    const row = document.getElementById(rowId);
    if(!row) return;
    // 이미 입력된 값이 있으면(수정/임시저장 복원) 유지
    const _inEl = row.querySelector('input[data-amount]');
    const _inVal = parseFloat(String(_inEl?.value || '').replace(/[^\d]/g, '')) || 0;
    if(_inVal > 0) return;
    row.style.display = 'none';
  });
}

// ── 차량교통비 값 읽기 헬퍼 (선택된 항목의 금액 반환) ──
function _getPITransportAmount(){
  return gv('pi-transport');
}
// ── 차량교통비를 각 DB 필드에 매핑해 {field: value} 반환 ──
// ※ 자가운전보조금(self_driving)만 사용 (대중교통비 transportation 미지원)
function _getPITransportFields(amount){
  const amt = (amount !== undefined) ? amount : _getPITransportAmount();
  const pt  = _getPIPayTypeVal('transport');
  return {
    transportation_allowance: 0,
    transportation_pay_type:  'fixed',
    self_driving_allowance:   amt,
    self_driving_pay_type:    pt || 'fixed',
    transport_type:           'self_driving',
  };
}

// ── 계약서 고정 항목 readonly 토글 ──
// on=true : 계약서 값 채운 후 잠금 (편집 불가)
// on=false: 잠금 해제 (직원 미선택 or 계약 없을 때)
const _PI_CONTRACT_FIXED_IDS = [
  // ※ 'pi-base', 'pi-weekly-hol' 제외 — 자동계산 hidden input, _setPIContractReadonly 대상 아님
  'pi-site','pi-remote-area','pi-position',
  'pi-transport','pi-meal',
  'pi-research','pi-communication','pi-skill','pi-license',
  'pi-fitness','pi-self-dev','pi-book','pi-overseas'
  // ※ 'pi-childcare' 제외 — 보육수당은 매월 직접 입력 항목 (readonly 불가)
];
const _PI_PAY_TYPE_FIELDS = ['transport','meal','childcare','research','communication','fitness','self_dev','book','overseas'];

// input id → _piPayTypes 키 역매핑 (pay_type이 있는 항목만)
const _PI_ID_TO_PT_FIELD = {
  'pi-transport':   'transport',
  'pi-meal':        'meal',
  'pi-research':    'research',
  'pi-communication':'communication',
  'pi-fitness':     'fitness',
  'pi-self-dev':    'self_dev',
  'pi-book':        'book',
  'pi-overseas':    'overseas',
};

function _setPIContractReadonly(on){
  // 입력 필드 잠금/해제
  _PI_CONTRACT_FIXED_IDS.forEach(id=>{
    const el = document.getElementById(id);
    if(!el) return;
    // daily/receipt 항목은 계약서 고정값이 없으므로 잠금 제외
    if(on){
      const ptField = _PI_ID_TO_PT_FIELD[id];
      const pt = ptField ? (_piPayTypes[ptField] || '') : '';
      if(pt === 'daily' || pt === 'receipt'){
        // daily: 비정기 섹션에서 직접 입력 → 잠금 해제 보장
        // receipt: 급여 입력 제외 대상 → 숨김 처리(값도 초기화)되어 입력 불가
        el.readOnly = false;
        el.classList.remove('pi-readonly-field');
        el.classList.remove('pi-input-locked');
        const _saved2 = el._savedOninput || 'onAmountInput(this,calcPI)';
        el.setAttribute('oninput', _saved2);
        return;
      }
    }
    if(on){
      el.readOnly = true;
      el.classList.add('pi-readonly-field');
      el.classList.add('pi-input-locked');
      el._savedOninput = el.getAttribute('oninput') || 'onAmountInput(this,calcPI)';
      el.removeAttribute('oninput');
    } else {
      el.readOnly = false;
      el.classList.remove('pi-readonly-field');
      el.classList.remove('pi-input-locked');
      const saved = el._savedOninput || 'onAmountInput(this,calcPI)';
      el.setAttribute('oninput', saved);
    }

  });

  // ── 정기 상여금(pi-bonus) 계약서 고정값 잠금/해제 ──
  // piContract.regular_bonus > 0 인 경우에만 잠금 적용
  (function(){
    const bonusEl    = document.getElementById('pi-bonus');
    const hasContractBonus = on && piContract && (parseFloat(piContract.regular_bonus)||0) > 0;
    if(bonusEl){
      if(hasContractBonus){
        bonusEl.readOnly = true;
        bonusEl.classList.add('pi-readonly-field');
        bonusEl.classList.add('pi-input-locked');
        bonusEl._savedOninput = bonusEl.getAttribute('oninput') || 'onAmountInput(this,calcPI)';
        bonusEl.removeAttribute('oninput');
      } else {
        bonusEl.readOnly = false;
        bonusEl.classList.remove('pi-readonly-field');
        bonusEl.classList.remove('pi-input-locked');
        const saved = bonusEl._savedOninput || 'onAmountInput(this,calcPI)';
        bonusEl.setAttribute('oninput', saved);
      }
    }
  })();

  // 지급유형 select 잠금/해제
  // ※ fixed(매월 정기지급) 항목은 select 자체가 이미 숨겨지고 배지로 대체되므로
  //   잠금 여부와 무관하게 select disabled 처리는 daily/receipt 항목에만 적용
  _PI_PAY_TYPE_FIELDS.forEach(field=>{
    const ptSel   = document.getElementById(`pi-${_piFieldToHtmlId(field)}-pay-type-select`);
    const ptBadge = document.getElementById(`pi-${_piFieldToHtmlId(field)}-pt-badge`);
    const isFixed = _piPayTypes[field] === 'fixed';
    if(ptSel){
      // fixed 배지가 보이는 동안에는 select 항상 숨김 유지 (잠금 무관)
      if(isFixed){
        ptSel.style.display = 'none';
        ptSel.disabled = false; // 내부 값은 유지, 숨김으로 편집 차단
      } else {
        ptSel.style.display = '';
        ptSel.disabled = on;
      }
    }
    // 배지 상태는 setPIPayType에서 이미 제어하므로 여기서는 건드리지 않음
  });
}

/**
 * 계약정보 모달 열기 (좌측 계약정보 카드 헤더의 파란 버튼)
 * → 근로계약 조회 모달(viewContract)을 호출
 */
function _openPIContractInfo(){
  if(!piContract || !piContract.id){
    toast('계약 정보를 불러오는 중입니다.', 'error');
    return;
  }
  viewContract(piContract.id);
}

function clearPIFields(){
  // pi-dependents는 직원별 고정값이므로 여기서 초기화하지 않음 (clearPI에서만 리셋)
  // 기타수당 동적 항목 초기화 (이전 직원 잔류 방지)
  if(typeof _restorePIEtcAllowanceItems === 'function') _restorePIEtcAllowanceItems([]);
  ['pi-base','pi-weekly-hol','pi-site','pi-remote-area','pi-position','pi-skill','pi-license','pi-transport','pi-meal','pi-childcare','pi-research','pi-fitness','pi-self-dev','pi-book','pi-overseas',
   'pi-ot-hours','pi-night-hours','pi-hol-hours',
   'pi-annual-pay','pi-bonus','pi-performance','pi-communication',
   'pi-std-pay','pi-yearend','pi-yearend-memo','pi-health-adj-retro','pi-advance','pi-work-days','pi-total-hours',
   'pi-pension-fixed','pi-health-fixed','pi-ltcare-fixed','pi-employ-fixed',
   'pi-monthly-agreed-input'
  ].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  ['pi-ot-pay-disp','pi-night-pay-disp','pi-hol-pay-disp',
   'pi-ot-pay-disp-simple','pi-night-pay-disp-simple','pi-hol-pay-disp-simple'].forEach(id=>{const el=document.getElementById(id);if(el)el.textContent='0원';});
  const _whdDesc=document.getElementById('pi-weekly-hol-desc'); if(_whdDesc) _whdDesc.textContent='';
  const _whdDisp=document.getElementById('pi-weekly-hol-full-disp'); if(_whdDisp) _whdDisp.value='0원';
  const _ppDisp=document.getElementById('pi-pay-period'); if(_ppDisp) _ppDisp.value='';
  const _hwReset=document.getElementById('pi-hourly-wage-disp'); if(_hwReset) _hwReset.textContent='-';
  const _maReset=document.getElementById('pi-monthly-agreed-disp'); if(_maReset) _maReset.textContent='-';
  { const _maRowR=document.getElementById('pi-row-monthly-agreed'); if(_maRowR) _maRowR.style.display=''; }
  // 연말정산·기타 textarea 메모 초기화
  ['pi-health-adj-yearend-memo','pi-ltcare-adj-yearend-memo','pi-yearend-memo','pi-advance-memo']
    .forEach(id=>{ const el=document.getElementById(id); if(el) el.value=''; });
  // 직전월 메모 인계 배너 숨김
  _hidePrevMemoBanner();
  // 연차수당 자동계산 체크박스 초기화
  const _autoChkReset=document.getElementById('pi-annual-auto-chk');
  if(_autoChkReset){ _autoChkReset.checked=false; }
  const _annPayReset=document.getElementById('pi-annual-pay');
  if(_annPayReset){ _annPayReset.readOnly=false; _annPayReset.classList.remove('pi-input-readonly'); }
  ['pi-gross-disp2','pi-ded-disp2','pi-net-disp2'].forEach(id=>document.getElementById(id).textContent='0원');
  const d1=document.getElementById('pi-ded-detail'); if(d1) d1.innerHTML='';
  const d2=document.getElementById('pi-ded-detail-fixed'); if(d2) d2.innerHTML='';
  // 결근·조퇴·지각 초기화
  { const _el = document.getElementById('pi-absent-dates'); if(_el){ _el.value = ''; } const _d = document.getElementById('pi-absent-data'); if(_d){ _d.value = '[]'; } }
  { const _el = document.getElementById('pi-earlyleave-data'); if(_el){ _el.value = '[]'; } }
  { const _el = document.getElementById('pi-late-data'); if(_el){ _el.value = '[]'; } }
  _resetPIAttendanceSummary();
}
function clearPI(){
  // ── 직원이 선택된 상태라면 "입력값 리셋" 모드 실행 ──────────────────────────
  // 산정기준(계약 정보), 정기 지급항목, 연차 현황, 직전월 메모는 그대로 보존.
  // 비정기 지급항목·정산/추가공제 금액·근로 실적만 만근 기준으로 복원.
  const _empId = document.getElementById('pi-employee')?.value;
  if(_empId && piContract){
    _resetPIInputsOnly();
    return;
  }
  // ── 직원 미선택 상태: 기존 완전 초기화 ────────────────────────────────────
  document.getElementById('pi-employee').value='';
  document.getElementById('pi-contract-card').style.display='none';
  const _depEl=document.getElementById('pi-dependents'); if(_depEl) _depEl.value=0;
  // 근로 실적 자동산출 패널 초기화
  const _wp=document.getElementById('pi-work-auto-panel'); if(_wp) _wp.style.display='none';
  const _sw=document.getElementById('pi-ot-pay-simple-wrap'); if(_sw) _sw.style.display='none';
  // 지급일 readonly 해제 + 배지 숨김
  const _pdEl=document.getElementById('pi-paydate');
  if(_pdEl){ _pdEl.readOnly=false; _pdEl.classList.remove('pi-input-locked'); }
  const _pdBadge=document.getElementById('pi-paydate-badge'); if(_pdBadge) _pdBadge.style.display='none';
  _setPIContractReadonly(false); // 잠금 해제
  piContract=null; clearPIFields();
  // 직원 초기화 시 회사 allowance_config로 항목 show/hide 복원
  const _clrCoId = currentGlobalCompanyId || document.getElementById('pi-company')?.value;
  const _clrCo   = allCompanies.find(c=>c.id===_clrCoId);
  if(typeof applyPIAllowanceConfig === 'function')
    applyPIAllowanceConfig(_clrCo?.allowance_config ?? null);
}

// ── 입력값 리셋 (직원·계약 선택 상태 유지, 만근 기준 복원) ──────────────────
// ■ 보존 항목 (손대지 않음):
//   - 직원 선택 / 계약 카드 (산정기준: 산정기간·통상시급 포함)
//   - 정기 지급항목 (base·weekly-hol·계약 고정 수당 등 — _setPIContractReadonly로 잠긴 값)
//   - 연차 현황 박스 (calcAnnualLeaveTable 재실행으로 자동 갱신)
//   - 4개 정산 메모 (직전월 인계 또는 사용자 입력 보호)
// ■ 초기화 항목:
//   - 비정기 지급항목 (연차수당·상여·성과·실비·통신·기타)
//   - 근로 실적 (만근 기준으로 재계산)
//   - 정산/추가공제 금액 (0으로)
//   - 초과·야간·휴일 근로시간
//   - 메모(note)
// ────────────────────────────────────────────────────────────────────────────
function _resetPIInputsOnly(){
  // 1) 비정기 지급항목 금액 초기화
  [
    'pi-annual-pay',
    'pi-bonus','pi-performance',
    'pi-communication',
  ].forEach(id=>{ const el=document.getElementById(id); if(el) el.value=''; });

  // 기타수당 동적 항목 초기화 (비정기 입력값이므로)
  if(typeof _restorePIEtcAllowanceItems === 'function') _restorePIEtcAllowanceItems([]);

  // 2) 초과·야간·휴일 근로시간 초기화
  ['pi-ot-hours','pi-night-hours','pi-hol-hours'].forEach(id=>{
    const el=document.getElementById(id); if(el) el.value='';
  });
  ['pi-ot-pay-disp','pi-night-pay-disp','pi-hol-pay-disp',
   'pi-ot-pay-disp-simple','pi-night-pay-disp-simple','pi-hol-pay-disp-simple'
  ].forEach(id=>{ const el=document.getElementById(id); if(el) el.textContent='0원'; });

  // 3) 정산/추가공제 금액만 초기화 (메모는 보존)
  [
    'pi-health-adj-yearend','pi-ltcare-adj-yearend',
    'pi-yearend',
    'pi-health-adj-retro','pi-advance',
    'pi-std-pay',
    'pi-pension-fixed','pi-health-fixed','pi-ltcare-fixed','pi-employ-fixed',
  ].forEach(id=>{ const el=document.getElementById(id); if(el) el.value=''; });

  // 4) 메모(비고) 초기화
  const _noteEl=document.getElementById('pi-note'); if(_noteEl) _noteEl.value='';

  // 5) 연차수당 자동계산 체크박스 초기화
  const _chkRst=document.getElementById('pi-annual-auto-chk');
  if(_chkRst){ _chkRst.checked=false; }
  const _apRst=document.getElementById('pi-annual-pay');
  if(_apRst){ _apRst.readOnly=false; _apRst.classList.remove('pi-input-readonly'); }

  // 6) 수정 모드 해제
  piEditPayrollId = null;
  _piEditSnapshot = null;  // 스냅샷 초기화
  _updatePIBottomBtns();

  // 7) 근로 실적 패널 리셋 후 만근 기준 재계산
  const _wpR=document.getElementById('pi-work-auto-panel'); if(_wpR) _wpR.style.display='none';
  const _swR=document.getElementById('pi-ot-pay-simple-wrap'); if(_swR) _swR.style.display='none';
  ['pi-work-days','pi-total-hours'].forEach(id=>{ const el=document.getElementById(id); if(el) el.value=''; });
  _applyPIDefaultWorkDays(true);  // 만근 기준 근로일수 재입력
  _piDailyWorkLogApply(); // 상용직 아님 일용직: 일별 공수 그리드 (2026-09-03)
  _applyPIOvertimeAutoFill(); // 추가근무 실적 → 연장/야간/휴일 자동 입력 (2026-09-17)

  // 8) 연차 현황 재계산
  calcAnnualLeaveTable();

  // 9) 지급일 재적용 (고객사 설정 기준)
  _applyPIPayDate(true);

  // 10) 공제 재계산
  calcPI();

  toast('입력값을 초기화했습니다.', 'info');
}
// ─── 수정 모드 상태 ───
let piEditPayrollId = null; // 수정 중인 payroll ID (null이면 신규)

// ─── 원상복구 비교용 스냅샷 ───
let _piEditSnapshot = null; // 수정 모드 진입·복원 직후 폼 상태 (JSON string)

/** 스냅샷 비교 대상 폼 필드 ID 목록 */
const _PI_SNAP_FIELDS = [
  // pi-base 제외: type="hidden", calcPI()가 pi-work-days 기반으로 자동계산 — 사용자 직접 입력 불가
  'pi-position','pi-remote-area','pi-site','pi-skill','pi-license',
  'pi-transport','pi-meal','pi-childcare','pi-research',
  'pi-fitness','pi-self-dev','pi-book','pi-overseas',
  'pi-annual-pay','pi-bonus','pi-performance',
  'pi-communication',
  'pi-ot-hours','pi-night-hours','pi-hol-hours','pi-work-days',
  'pi-yearend','pi-yearend-memo',
  'pi-health-adj-yearend','pi-health-adj-yearend-memo',
  'pi-ltcare-adj-yearend','pi-ltcare-adj-yearend-memo',
  'pi-advance','pi-advance-memo',
  'pi-std-pay','pi-paydate','pi-note','pi-dependents',
  'pi-pension-fixed','pi-health-fixed','pi-ltcare-fixed','pi-employ-fixed',
  'pi-monthly-agreed-input',
];

/** 현재 폼 상태를 JSON 문자열로 반환 (스냅샷 저장·비교용) */
function _readPIFormSnapshot(){
  const obj = {};
  _PI_SNAP_FIELDS.forEach(id => {
    const el = document.getElementById(id);
    if(!el) return;
    obj[id] = el.value;
  });
  return JSON.stringify(obj);
}

/** 원상복구 버튼 활성/비활성 갱신 */
function _checkPIRestoreBtn(){
  const btn = document.getElementById('pi-clear-btn');
  if(!btn) return;
  if(!piEditPayrollId){
    btn.disabled = false;
    return;
  }
  if(_piEditSnapshot === null){
    btn.disabled = true;
    return;
  }
  const _curSnap = _readPIFormSnapshot();
  const changed = (_curSnap !== _piEditSnapshot);
  btn.disabled = !changed;
}

/**
 * 하단 버튼 영역(초기화/원상복구 · 취소/수정취소)을
 * 현재 모드(신규/수정)에 맞게 레이블·스타일 갱신.
 */
function _updatePIBottomBtns(){
  // ── 취소 버튼 ──
  const cancelBtn   = document.getElementById('pi-cancel-btn');
  const cancelLabel = document.getElementById('pi-cancel-btn-label');
  // ── 초기화/원상복구 버튼 ──
  const clearBtn   = document.getElementById('pi-clear-btn');
  const clearLabel = document.getElementById('pi-clear-btn-label');
  const clearIcon  = document.getElementById('pi-clear-btn-icon');

  if(piEditPayrollId){
    // ── 수정 모드 ──
    if(cancelBtn && cancelLabel){
      cancelLabel.textContent      = '수정 취소';
      cancelBtn.classList.remove('btn-warning');
      cancelBtn.classList.add('btn-secondary');
    }
    if(clearBtn && clearLabel){
      clearLabel.textContent       = '원상복구';
      if(clearIcon) clearIcon.className = 'fas fa-rotate-left';
      clearBtn.classList.remove('btn-warning');
      clearBtn.classList.add('btn-secondary');
    }
    // 진입 직후(스냅샷 있음)에는 비활성 → 변경 감지 후 활성
    _checkPIRestoreBtn();
  } else {
    // ── 신규 모드 ──
    if(cancelBtn && cancelLabel){
      cancelLabel.textContent      = '취소';
      cancelBtn.classList.remove('btn-warning');
      cancelBtn.classList.add('btn-secondary');
    }
    if(clearBtn && clearLabel){
      clearLabel.textContent       = '초기화';
      if(clearIcon) clearIcon.className = 'fas fa-redo';
      clearBtn.classList.remove('btn-warning');
      clearBtn.classList.add('btn-secondary');
    }
    // 신규 모드: 초기화 버튼 항상 활성 보장
    _checkPIRestoreBtn();
  }
  // 모드 전환 시마다 임시저장 버튼 활성/비활성 동기화
  _updatePIDraftBtnForMode();
}
/** 하위호환 alias */
const _updatePICancelBtn = _updatePIBottomBtns;

/**
 * 수정 모드에서 임시저장 버튼 클릭 시 안내 알림 모달
 */
function _showPIDraftEditModeAlert(){
  const old = document.getElementById('pi-draft-edit-alert-modal');
  if(old) old.remove();

  const modal = document.createElement('div');
  modal.id = 'pi-draft-edit-alert-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:32px 28px;max-width:340px;width:calc(100% - 32px);box-shadow:0 20px 60px rgba(0,0,0,.25);text-align:center;">
      <div style="width:52px;height:52px;border-radius:50%;background:linear-gradient(135deg,#fde68a,#f59e0b);display:flex;align-items:center;justify-content:center;margin:0 auto 16px;">
        <i class="fas fa-lock" style="color:#fff;font-size:22px;"></i>
      </div>
      <div style="font-size:16px;font-weight:800;color:#1e1b4b;margin-bottom:10px;">임시저장 사용 불가</div>
      <div style="font-size:13px;color:#6b7280;line-height:1.6;margin-bottom:24px;">
        수정 모드에서는 임시저장을<br>지원하지 않습니다.
      </div>
      <button onclick="document.getElementById('pi-draft-edit-alert-modal').remove()"
        class="btn btn-indigo" style="width:100%;padding:12px;font-size:14px;">
        확인
      </button>
    </div>`;
  // 배경 클릭으로도 닫기
  modal.addEventListener('click', e => { if(e.target === modal) modal.remove(); });
  document.body.appendChild(modal);
}

/**
 * 수정 모드 여부에 따라 임시저장 버튼 활성/비활성 전환
 * - 수정 모드(piEditPayrollId !== null): disabled + 반투명
 * - 신규 모드: enabled
 */
function _updatePIDraftBtnForMode(){
  const btn = document.getElementById('pi-draft-btn');
  if(!btn) return;
  if(piEditPayrollId){
    // disabled 대신 aria-disabled 사용 → onclick 이벤트 유지 (클릭 시 안내 알림 표시)
    btn.disabled               = false;
    btn.setAttribute('aria-disabled', 'true');
    btn.style.opacity          = '0.4';
    btn.style.cursor           = 'not-allowed';
    btn.title                  = '수정 모드에서는 임시저장을 사용할 수 없습니다.';
  } else {
    btn.disabled               = false;
    btn.removeAttribute('aria-disabled');
    btn.style.opacity          = '';
    btn.style.cursor           = '';
    btn.title                  = '';
  }
  _updatePIDraftDeleteBtn();
}

/**
 * 임시저장 이어쓰기 모드(piDraftId 존재)일 때 임시저장 옆 삭제 버튼 표시
 * - 수정 모드에서는 숨김
 */
function _updatePIDraftDeleteBtn(){
  const btn = document.getElementById('pi-draft-delete-btn');
  if(!btn) return;
  btn.style.display = (piDraftId && !piEditPayrollId) ? '' : 'none';
}

/**
 * 신규 임시저장 완료 후 '계속 입력' / '목록으로 돌아가기' 선택 모달
 */
function _showPIDraftSavedModal(yr, mo, timeStr){
  // 기존 모달 제거
  const old = document.getElementById('pi-draft-saved-modal');
  if(old) old.remove();

  const modal = document.createElement('div');
  modal.id = 'pi-draft-saved-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:32px 28px;max-width:360px;width:calc(100%-32px);box-shadow:0 20px 60px rgba(0,0,0,.25);text-align:center;">
      <div style="width:52px;height:52px;border-radius:50%;background:linear-gradient(135deg,#6ee7b7,#10b981);display:flex;align-items:center;justify-content:center;margin:0 auto 16px;">
        <i class="fas fa-floppy-disk" style="color:#fff;font-size:22px;"></i>
      </div>
      <div style="font-size:16px;font-weight:800;color:#1e1b4b;margin-bottom:8px;">임시저장 완료</div>
      <div style="font-size:13px;color:#6b7280;margin-bottom:24px;">
        작성 중인 급여가 임시저장 되었습니다.<br>
        <span style="font-size:11.5px;color:#9ca3af;">${yr}년 ${mo}월 · ${timeStr} 저장</span>
      </div>
      <div style="display:flex;gap:10px;">
        <button onclick="document.getElementById('pi-draft-saved-modal').remove()"
          style="flex:1;padding:11px;background:#f1f5f9;color:#374151;border:1.5px solid #e2e8f0;border-radius:9px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;">
          <i class="fas fa-pen" style="margin-right:5px;"></i>계속 입력
        </button>
        <button onclick="document.getElementById('pi-draft-saved-modal').remove(); backToPITargetList();"
          class="btn btn-indigo" style="flex:1;padding:11px;font-size:13px;">
          <i class="fas fa-list" style="margin-right:5px;"></i>목록으로 돌아가기
        </button>
      </div>
    </div>`;
  document.body.appendChild(modal);
}

/**
 * 급여 저장 완료 모달
 * @param {string} empName  근로자명
 * @param {number} yr       지급 연도
 * @param {number} mo       지급 월
 * @param {string} payrollId 저장된 payroll ID (급여명세서 보기에 사용)
 * @param {boolean} isEdit  수정 모드 여부 (메시지 문구 분기)
 */
function _showPISavedModal(empName, yr, mo, payrollId, isEdit){
  const old = document.getElementById('pi-saved-modal');
  if(old) old.remove();

  const modal = document.createElement('div');
  modal.id = 'pi-saved-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:32px 28px;max-width:380px;width:calc(100% - 32px);box-shadow:0 20px 60px rgba(0,0,0,.25);text-align:center;">
      <div style="width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#6ee7b7,#10b981);display:flex;align-items:center;justify-content:center;margin:0 auto 16px;">
        <i class="fas fa-check" style="color:#fff;font-size:24px;"></i>
      </div>
      <div style="font-size:16px;font-weight:800;color:#1e1b4b;margin-bottom:10px;">
        ${isEdit ? '수정 저장 완료' : '급여 저장 완료'}
      </div>
      <div style="font-size:13.5px;color:#374151;margin-bottom:24px;line-height:1.7;">
        <strong>${empName}</strong>님의<br>
        <strong>${yr}년 ${mo}월 급여</strong>가 저장되었습니다.
      </div>
      <div style="display:flex;gap:10px;">
        <button
          onclick="document.getElementById('pi-saved-modal').remove(); openPayslipModal('${payrollId}');"
          class="btn btn-indigo" style="flex:1;padding:12px 8px;font-size:13px;">
          <i class="fas fa-file-invoice-dollar" style="margin-right:5px;"></i>급여명세서 보기
        </button>
        <button
          onclick="document.getElementById('pi-saved-modal').remove(); loadPITargetList();"
          style="flex:1;padding:12px 8px;background:#f1f5f9;color:#374151;border:1.5px solid #e2e8f0;border-radius:9px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;">
          <i class="fas fa-list" style="margin-right:5px;"></i>지급대상 목록 보기
        </button>
      </div>
    </div>`;
  document.body.appendChild(modal);
}

// ─── 임시저장 상태 ───
let piDraftId = null; // 현재 임시저장 레코드 ID (null이면 없음)

// ─── 차량유지비 유형 (항상 self_driving 고정) ───
let _piTransportType = 'self_driving';

