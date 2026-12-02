import { formatMinor } from "../api/client";

export type Receipt = {
  status: string; receiptNumber: string; amountMinor: number; currencyCode: string; method: string; paidAt: string;
  patient: { name: string; mrn: string };
  visit: { number: string; queueNumber: string; clinic: string; provider: string; service: string };
  invoice: { number: string; originalAmountMinor: number; discountAmountMinor: number; finalAmountMinor: number };
  paidToDateMinor: number; remainingMinor: number; serviceCaseNumber: number | null;
};

export default function ReceiptPaper({ receipt, language, backLabel, onBack }: { receipt: Receipt; language: "ar" | "en"; backLabel: string; onBack: () => void }) {
  const ar = language === "ar";
  const money = (value: number) => formatMinor(value, receipt.currencyCode, language);
  const isCase = receipt.serviceCaseNumber !== null;
  return <section className="page-content"><div className="receipt-paper">
    <div className="receipt-head"><b>{ar ? "إيصال تحصيل" : "PAYMENT RECEIPT"}</b><span>{ar ? "المستشفى التخصصي" : "Specialist Hospital"}</span></div>
    <h2>{ar ? "تم تأكيد التحصيل" : "Payment confirmed"}</h2>
    <div className="receipt-number">{receipt.receiptNumber}</div>
    <div className="receipt-grid">
      <span>{ar ? "المريض" : "Patient"}</span><b>{receipt.patient.name}</b>
      <span>MRN</span><b>{receipt.patient.mrn}</b>
      {isCase
        ? <><span>{ar ? "رقم مرجع الخدمة" : "Service reference"}</span><b>{receipt.serviceCaseNumber}</b></>
        : <><span>{ar ? "رقم الزيارة" : "Visit"}</span><b>{receipt.visit.number}</b><span>{ar ? "رقم الدور" : "Queue"}</span><b>{receipt.visit.queueNumber}</b></>}
      <span>{ar ? "العيادة" : "Clinic"}</span><b>{receipt.visit.clinic}</b>
      <span>{ar ? "الطبيب" : "Provider"}</span><b>{receipt.visit.provider}</b>
      <span>{ar ? "الخدمة" : "Service"}</span><b>{receipt.visit.service}</b>
      <span>{ar ? "الفاتورة" : "Invoice"}</span><b>{receipt.invoice.number}</b>
      {isCase
        ? <><span>{ar ? "إجمالي الخدمة" : "Service total"}</span><b>{money(receipt.invoice.finalAmountMinor)}</b></>
        : <><span>{ar ? "السعر الأصلي" : "Original amount"}</span><b>{money(receipt.invoice.originalAmountMinor)}</b><span>{ar ? "الخصم" : "Discount"}</span><b>{money(receipt.invoice.discountAmountMinor)}</b></>}
      <span>{ar ? "المبلغ المحصل" : "Paid amount"}</span><b>{money(receipt.amountMinor)}</b>
      {isCase && <><span>{ar ? "المدفوع الإجمالي" : "Paid to date"}</span><b>{money(receipt.paidToDateMinor)}</b><span>{ar ? "المتبقي" : "Remaining"}</span><b>{money(receipt.remainingMinor)}</b></>}
      <span>{ar ? "طريقة الدفع" : "Payment method"}</span><b>{receipt.method}</b>
      <span>{ar ? "وقت التحصيل" : "Paid at"}</span><b>{new Date(receipt.paidAt).toLocaleString(ar ? "ar" : "en")}</b>
    </div>
    <div className="receipt-actions">
      <button className="primary-action" onClick={() => window.print()}>{ar ? "طباعة إيصال المريض" : "Print patient receipt"}</button>
      <button className="secondary-action" onClick={onBack}>{backLabel}</button>
    </div>
  </div></section>;
}
