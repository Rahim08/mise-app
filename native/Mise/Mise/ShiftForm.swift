import Foundation

// Разбор shift_expenses одной смены на «что показывает форма закрытия смены» и «что форма
// не трогает». Порт lib/shiftForm.ts (веб) — алгоритм 1:1.
//
// Аудит 2026-09-27: раньше форма грузила строку с employee_id в empExtras[emp] (одно поле на
// сотрудника) и при сохранении удаляла ВСЕ старые строки смены, пересоздавая только то, что
// было в форме: ЗП-долг (note SALPERIOD:) превращался в «Имя (экстра)» без метки (фантомные
// долги SO 31.08), дубли одного сотрудника/категории за день терялись, строки уволенных и
// выключенных категорий удалялись. Теперь форма «владеет» только тем, что может честно
// показать и пересоздать; остальное не удаляется, а его оплаченная часть входит в расход дня.

let salperiodPrefix = "SALPERIOD:"

/// Деньги — до центов, без float-хвостов вида 482.49999999999864.
func round2(_ v: Double) -> Double { (v * 100).rounded() / 100 }

struct ShiftFormSplit {
    var customExpenses: [CustomExpenseDraft] = []
    var catAmounts: [String: Double] = [:]
    var catNotes: [String: String] = [:]
    var catUnpaid: [String: Bool] = [:]
    var empExtras: [String: Double] = [:]
    var empUnpaid: [String: Bool] = [:]
    /// Строки, которые форма пересоздаёт при сохранении (их и только их можно удалять).
    var ownedIds: [String] = []
    /// Оплаченные строки вне формы (уволенный сотрудник, выключенная категория, …) — в расход дня.
    var unmanagedPaidTotal: Double = 0
    /// Погашения долгов, сделанные ЭТОЙ сменой (paid_shift_id == shiftId) — в расход дня.
    var settledTodayTotal: Double = 0
}

func splitShiftExpenses(_ rows: [ShiftExpense], shiftId: String,
                        activeCategoryIds: Set<String>, activeEmployeeIds: Set<String>,
                        includeCustom: Bool = false) -> ShiftFormSplit {
    var out = ShiftFormSplit()
    var unpaidByKey: [String: Bool] = [:]
    for e in rows {
        let amount = e.amount ?? 0
        if let paidShift = e.paid_shift_id {
            if paidShift == shiftId { out.settledTodayTotal += amount }
            continue // историческая пометка «долг был здесь» — не считается и не трогается
        }
        let unpaid = e.is_paid == false
        let isSalaryDebt = e.note?.hasPrefix(salperiodPrefix) ?? false
        if e.is_custom == true {
            if includeCustom, !isSalaryDebt, e.category_id == nil, e.employee_id == nil,
               let name = e.category_name, !normalizeExpenseName(name).isEmpty {
                out.customExpenses.append(CustomExpenseDraft(id: e.id, name: name,
                    amount: String(round2(amount)), unpaid: unpaid, note: e.note ?? ""))
                out.ownedIds.append(e.id)
            } else if !unpaid {
                out.unmanagedPaidTotal += amount
            }
            continue
        }
        var key: String? = nil
        if !isSalaryDebt {
            if let emp = e.employee_id { key = activeEmployeeIds.contains(emp) ? "e:" + emp : nil }
            else if let cat = e.category_id { key = activeCategoryIds.contains(cat) ? "c:" + cat : nil }
        }
        // Смешанные «оплачено»/«в долг» на одном ключе — строки другого статуса остаются вне
        // формы (не удаляются), а не перекрашиваются молча.
        if let key, unpaidByKey[key] == nil || unpaidByKey[key] == unpaid {
            unpaidByKey[key] = unpaid
            let id = String(key.dropFirst(2))
            out.ownedIds.append(e.id)
            if key.hasPrefix("e:") {
                out.empExtras[id, default: 0] += amount
                if unpaid { out.empUnpaid[id] = true }
            } else {
                out.catAmounts[id, default: 0] += amount
                if unpaid { out.catUnpaid[id] = true }
                if let n = e.note, !n.isEmpty, out.catNotes[id] == nil { out.catNotes[id] = n }
            }
            continue
        }
        if !unpaid { out.unmanagedPaidTotal += amount }
    }
    out.unmanagedPaidTotal = round2(out.unmanagedPaidTotal)
    out.settledTodayTotal = round2(out.settledTodayTotal)
    return out
}

// MARK: инкассация: расход менеджера отдельно от авансов (паритет с lib/inkForm.ts)

/// `inkassations.expense/reason` общие для расхода менеджера и авансов (тег «Имя аванс €150,00·1fb7c57c»).
/// `own + advanceTotal` всегда равно `expense`.
struct InkSplit {
    var own = 0.0, ownReason = "", advances: [String] = [], advanceTotal = 0.0

    init(expense: Double, reason: String) {
        let parts = reason.isEmpty ? [] : reason.components(separatedBy: ", ")
        advances = parts.filter { Self.tagBody($0) != nil }
        ownReason = parts.filter { Self.tagBody($0) == nil }.joined(separator: ", ")
        let cents = (advances.reduce(0) { $0 + Self.tagAmount($1) } * 100).rounded()
        advanceTotal = min(max(0, expense), cents / 100)
        own = ((expense - advanceTotal) * 100).rounded() / 100
    }

    /// Текст менеджера + нетронутые теги авансов. Без правки — ровно загруженная строка.
    static func join(_ ownReason: String, loaded: String) -> String {
        let split = InkSplit(expense: 0, reason: loaded)
        if ownReason == split.ownReason { return loaded }
        return ([ownReason.trimmingCharacters(in: .whitespaces)] + split.advances)
            .filter { !$0.isEmpty }.joined(separator: ", ")
    }

    private static func tagBody(_ part: String) -> String? {
        guard let dot = part.range(of: "·", options: .backwards) else { return nil }
        let id = part[dot.upperBound...]
        return id.count >= 6 && id.allSatisfy(\.isHexDigit) ? String(part[..<dot.lowerBound]) : nil
    }

    private static func tagAmount(_ tag: String) -> Double {
        let raw = (tagBody(tag)?.components(separatedBy: "аванс").last ?? "")
            .filter { "0123456789.,".contains($0) }
        guard let sep = raw.lastIndex(where: { $0 == "." || $0 == "," }) else { return Double(raw) ?? 0 }
        let tail = raw[raw.index(after: sep)...]
        guard (1...2).contains(tail.count) else { return Double(raw.filter(\.isNumber)) ?? 0 }
        return Double(raw[..<sep].filter(\.isNumber) + "." + tail) ?? 0
    }
}
