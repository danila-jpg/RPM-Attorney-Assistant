export const caseStages = {
  new: "Новое", gathering: "Сбор информации", research: "Анализ законодательства",
  drafting: "Подготовка документов", waiting: "Ожидание ответа", hearing: "Ожидание заседания",
  reviewing: "В процессе рассмотрения", completed: "Завершено", archived: "В архиве"
};

export const caseCategories = {
  criminal: "Уголовное дело", administrative: "Административное дело", civil: "Гражданский спор",
  labor: "Трудовой спор", complaint: "Обжалование действий сотрудника", consultation: "Юридическая консультация",
  documents: "Подготовка документов", other: "Другое"
};

export const priorities = { low: "Низкий", normal: "Обычный", high: "Высокий", urgent: "Срочный" };
export const taskKinds = {
  meeting: "Встреча с клиентом", court: "Судебное заседание", deadline: "Срок подачи документов",
  payment: "Напоминание об оплате", materials: "Сбор материалов", preparation: "Подготовка к консультации",
  personal: "Индивидуальная задача"
};
export const taskStatuses = { open: "Запланировано", doing: "В работе", done: "Выполнено", cancelled: "Отменено" };

export const serviceKinds = {
  consultation: "Юридическая консультация", representation: "Представление интересов клиента",
  detention: "Сопровождение при задержании", complaint: "Составление жалобы",
  claim: "Подготовка искового заявления", petition: "Подготовка ходатайства",
  court: "Представительство в суде", review: "Анализ документов", custom: "Индивидуальная услуга"
};

export const caseTextFields = {
  description: "Описание ситуации", grounds: "Правовые основания", evidence: "Доказательства",
  notes: "Заметки", nextAction: "Следующее действие", outcome: "Итог дела"
};
