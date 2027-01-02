import CoreLocation
import SwiftUI

struct SellerView: View {
    @Environment(Session.self) private var session
    @State private var kitchen: Kitchen?
    @State private var orders: [Order] = []
    @State private var loaded = false
    @State private var problem: String?
    @State private var sheet: Sheet?
    @State private var lastCall = ""
    @State private var calling = false

    enum Sheet: Identifiable {
        case settings, documents, bag, holiday, availability(Dish), copy(Dish), dish(Dish?)
        var id: String { switch self { case .availability(let dish): "availability-" + dish.id; case .holiday: "holiday"; case .copy(let dish): "copy-" + dish.id; case .settings: "settings"; case .documents: "documents"; case .bag: "bag"; case .dish(let dish): dish?.id ?? "new" } }
    }

    var body: some View {
        NavigationStack {
            List {
                if let kitchen {
                    if kitchen.status != "live" || !kitchen.dishes.contains(where: { $0.active }) {
                        Section("Kitchen setup") {
                            Label("Kitchen details saved", systemImage: "checkmark.circle.fill")
                            if kitchen.status != "live" {
                                Label("Documents submitted", systemImage: kitchen.documentsProvided ? "checkmark.circle.fill" : "circle")
                                StatusNote(kitchen: kitchen) { sheet = .documents }
                            }
                            if kitchen.dishes.contains(where: { $0.active }) {
                                Label("Menu started", systemImage: "checkmark.circle.fill")
                            } else { Button("Add a dish to your menu", systemImage: "plus.circle") { sheet = .dish(nil) } }
                            Label("Open to buyers", systemImage: kitchen.status == "live" ? "checkmark.circle.fill" : "circle")
                        }
                    }
                    KitchenOrders(work: KitchenWork(orders))
                    EarningsOverview(kitchen: kitchen)
                    if kitchen.status == "live" {
                        let paused = kitchen.paused == true
                        Section {
                            if kitchen.renewDocuments { Button("Renew your documents", systemImage: "doc.badge.clock") { sheet = .documents } }
                            if paused { Label(kitchen.pausedUntilDay.map { "Taking preorders again on " + $0 } ?? "Preorders paused", systemImage: "hourglass").bold() }
                            if !paused { Button("Plan a break", systemImage: "calendar") { sheet = .holiday } }
                            ShareLink(item: Session.base.appending(path: "k").appending(component: kitchen.id)) { Label("Share my kitchen", systemImage: "square.and.arrow.up") }
                            ActionButton(title: paused ? "Take orders again" : "Busy? Stop new orders today", problem: $problem) { try await session.run("pause_orders", ["paused": !paused]); await load() }
                        }
                    }
                    Section("Menu") {
                        ForEach(kitchen.dishes) { dish in
                            Button { if dish.bag == nil { sheet = .dish(dish) } } label: {
                                HStack(spacing: 12) { FoodPicture(url: dish.smallPhotoUrl, type: dish.category).frame(width: 56, height: 56); VStack(alignment: .leading) { Text(dish.name); if let bag = dish.bag { Text("\(bag.left) left, until \(Order.clock(bag.until))").font(.subheadline).foregroundStyle(.secondary) } else if dish.photoUrl == nil { Label("Needs a photo", systemImage: "camera").font(.subheadline).foregroundStyle(Color.beetroot) } }; Spacer(); Text(dish.availability).foregroundStyle(.secondary) }
                            }.tint(.primary)
                            .contextMenu {
                                if dish.bag == nil {
                                    Button("Duplicate", systemImage: "doc.on.doc") { sheet = .copy(dish) }
                                    Button("Schedule return", systemImage: "calendar") { sheet = .availability(dish) }
                                    if dish.active { Button("Sold out today") { soldOut(dish) } }
                                }
                                Button(dish.active ? "Hide" : "Show now") { changeVisibility(dish) }
                            }
                            .swipeActions(edge: .leading) {
                                if dish.bag == nil { Button("Duplicate", systemImage: "doc.on.doc") { sheet = .copy(dish) }.tint(.beetroot) }
                            }
                            .swipeActions(allowsFullSwipe: false) {
                                Button(dish.active ? "Hide" : "Show") { changeVisibility(dish) }
                                if dish.bag == nil {
                                    if dish.active { Button("Sold out today") { soldOut(dish) }.tint(.beetroot) }
                                    Button("Schedule") { sheet = .availability(dish) }.tint(.blue)
                                }
                            }
                        }
                        Button("Add a dish", systemImage: "plus") { sheet = .dish(nil) }
                        if kitchen.status == "live", kitchen.dishes.contains(where: { $0.bag == nil }) { Button("Sell food today", systemImage: "bag") { sheet = .bag } }
                        NavigationLink { PantryView() } label: { Label("Stock and recipes", systemImage: "carrot") }
                        NavigationLink { OffersView() } label: { Label("Offers and rewards", systemImage: "tag") }
                    }
                    if kitchen.testMode == false { GettingPaid(kitchen: kitchen, problem: $problem) }
                    Section("All time") {
                        LabeledContent("Completed orders", value: "\(kitchen.orderCount ?? 0)")
                        LabeledContent("Sales before fees and costs", value: pounds(kitchen.salesPence ?? 0))
                        LabeledContent("Followers", value: "\(kitchen.followerCount ?? 0)")
                        if let free = kitchen.freeOrdersLeft, free > 0 { LabeledContent("Orders left without commission", value: "\(free)") }
                        if let owed = kitchen.owedPence, owed > 0 {
                            LabeledContent("Commission you owe", value: pounds(owed))
                            if owed >= kitchen.owedLimitPence ?? .max || kitchen.commissionOverdue == true { Text("Cash and card orders are paused until this is paid. Online orders still work.") }
                        }
                        if kitchen.status == "live" { Button("Send a last call") { calling = true } }
                        Button("Kitchen settings") { sheet = .settings }
                    }
                } else if loaded {
                    Section {
                        Text("Cook at home? Sell to people nearby.").font(.heading(22, .title2))
                        Text("You need council food registration (free), a hygiene certificate and insurance. Our staff review what you send before buyers can see your kitchen.")
                        Button("Set up my kitchen") { sheet = .settings }.mainButton()
                    }
                }
            }.onPeach()
            .navigationTitle(kitchen?.name ?? "My kitchen").topIcons()
            .task { while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(15)) } }
            .refreshable { await load() }
            .sheet(item: $sheet, onDismiss: { Task { await load() } }) {
                switch $0 {
                case .availability(let dish): DishSchedule(dish: dish)
                case .copy(let dish): DishForm(dish: dish, duplicate: true)
                case .holiday: HolidayForm()
                case .settings: KitchenForm(kitchen: kitchen)
                case .documents: DocumentsForm(kitchen: kitchen)
                case .bag: BagForm(dishes: kitchen?.dishes.filter { $0.bag == nil } ?? [])
                case .dish(let dish): DishForm(dish: dish)
                }
            }
            .alert("Send a last call", isPresented: $calling) {
                TextField("Orders close at 6pm today", text: $lastCall)
                Button("Send to followers") { Task { await attempt { try await session.run("send_last_call", ["message": lastCall]); lastCall = "" } } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("You can send one every 24 hours.") }
            .failure($problem)
        }
    }
    private func changeVisibility(_ dish: Dish) {
        Task { await attempt { try await session.run("set_dish_active", ["dishId": dish.id, "active": !dish.active]) } }
    }
    private func soldOut(_ dish: Dish) {
        Task { await attempt { try await session.run("set_dish_active", ["dishId": dish.id, "active": false, "todayOnly": true]) } }
    }
    private func attempt(_ work: () async throws -> Void) async { do { try await work(); await load() } catch { problem = error.localizedDescription } }
    private func load() async {
        do {
            kitchen = try await session.call("get_my_kitchen")
            var open: [Order] = []
            while true {
                let list: OrderList = try await session.call("list_kitchen_orders", ["offset": open.count])
                try Task.checkCancellation()
                let ids = Set(open.map(\.id))
                let new = list.orders.filter { !ids.contains($0.id) }
                open.append(contentsOf: new)
                if list.orders.count < 200 || new.isEmpty { break }
            }
            orders = open
        } catch let error as ApiError where error.message.contains("no kitchen yet") { kitchen = nil }
        catch { if !loaded && !Task.isCancelled { problem = error.localizedDescription } }
        loaded = true
    }
}

private struct EarningsOverview: View {
    @Environment(Session.self) private var session
    let kitchen: Kitchen
    @State private var month: Money?

    var body: some View {
        Section {
            NavigationLink { MoneyView() } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Label("Money this month", systemImage: "sterlingsign.circle").font(.headline)
                    if let month {
                        Text("\(pounds(abs(month.profitPence))) estimated \(month.profitPence < 0 ? "loss" : "profit")")
                            .font(.heading(24, .title2)).foregroundStyle(Color.beetroot)
                        Text("\(pounds(month.salesPence)) sales · \(month.orderCount) completed orders")
                        Text("\(pounds(month.commissionPence)) commission · \(pounds(month.costsPence)) recorded costs")
                        Text("Before tax and Stripe card fees.").foregroundStyle(Color.detail)
                    } else if let sales = kitchen.salesPence {
                        Text("\(pounds(sales)) in sales from all completed orders, before fees and costs")
                    }
                }.font(.subheadline).padding(.vertical, 4)
            }
        }.task(id: kitchen.orderCount) {
            let latest: Money? = try? await session.call("get_money")
            if !Task.isCancelled { month = latest }
        }
    }
}

extension Dish {
    var availability: String {
        if active { return pounds(pricePence) }
        if soldOutToday == true { return "Sold out today" }
        if let availableFromDay { return "Back " + availableFromDay }
        return "Hidden"
    }
}

private struct DishSchedule: View {
    @Environment(Session.self) private var session
    let dish: Dish
    @State private var back = UKDay.start(1)
    var body: some View {
        FormSheet(title: "Schedule return", save: "Hide until this date", work: {
            try await session.run("set_dish_active", ["dishId": dish.id, "active": false, "availableFromDay": UKDay.key(back)])
        }) {
            Text(dish.name).font(.headline)
            DatePicker("Back on the menu", selection: $back, in: UKDay.start(1)...UKDay.start(365), displayedComponents: .date)
                .environment(\.timeZone, UKDay.zone)
        }
    }
}

private struct HolidayForm: View {
    @Environment(Session.self) private var session
    @State private var back = UKDay.start(7)
    var body: some View {
        FormSheet(title: "Plan a break", save: "Pause preorders now", work: {
            try await session.run("pause_orders", ["paused": true, "untilDay": UKDay.key(back)])
        }) {
            Section {
                DatePicker("First day back", selection: $back, in: UKDay.start(1)...UKDay.start(365), displayedComponents: .date)
                    .environment(\.timeZone, UKDay.zone)
            } footer: { Text("Preorders resume at midnight UK time on this date. Existing orders and ready-now listings are unchanged.") }
        }
    }
}

struct NewOrder: View {
    let order: Order
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("New order").font(.heading(22, .title2))
            Text(order.answerTime.map { "Answer by \($0)" } ?? "Needs your answer").fontWeight(.medium)
            ForEach(order.items.indices, id: \.self) { Text("\(order.items[$0].quantity) × \(order.items[$0].name)").font(.headline) }
            Text("\(order.time). \(pounds(order.totalPence))")
            if let note = order.allergyNote { Label("Allergy note: \(note)", systemImage: "exclamationmark.triangle.fill").bold() }
            Text("Accept or decline").fontWeight(.bold)
        }.foregroundStyle(Color.onTurmeric).padding(.vertical, 6)
    }
}

/// Bank and card details are typed on Stripe's own pages, never in the app.
private struct GettingPaid: View {
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL
    let kitchen: Kitchen
    @Binding var problem: String?
    var body: some View {
        Section("Getting paid") {
            if kitchen.accepts.contains("online") {
                Label(kitchen.onlinePaymentsReady == true ? "Online payments are on" : "Online payments are off", systemImage: kitchen.onlinePaymentsReady == true ? "checkmark.circle.fill" : "building.columns")
                if kitchen.onlinePaymentsReady != true { open("Connect your bank", "set_up_online_payments") }
            }
            if kitchen.accepts.contains(where: { $0 != "online" }) {
                Label(kitchen.commissionCardSaved == true ? "Commission card saved" : "Save a card to take cash", systemImage: kitchen.commissionCardSaved == true ? "checkmark.circle.fill" : "creditcard")
                open(kitchen.commissionCardSaved == true ? "Change card" : "Save a card", "save_commission_card")
            }
            if let owed = kitchen.owedPence, owed >= 30 { open("Pay \(pounds(owed)) commission now", "pay_commission") }
            ForEach(kitchen.invoices ?? [], id: \.month) { invoice in
                LabeledContent {
                    Text(pounds(invoice.pence))
                } label: {
                    Text("\(invoice.monthName) invoice")
                    if invoice.status == "paid" { Text("Paid") }
                    else if kitchen.commissionOverdue == true { Text("Overdue") }
                    else { Text("Due \(invoice.chargeDate.formatted(.dateTime.day().month()))") }
                }
            }
        }
    }
    private func open(_ title: String, _ action: String) -> some View {
        ActionButton(title: title, problem: $problem) { let link: Link = try await session.call(action); openURL(link.url) }
    }
}

private struct StatusNote: View {
    let kitchen: Kitchen
    let open: () -> Void
    var body: some View {
        switch kitchen.status {
        case "pending":
            Text("Your kitchen isn't open to buyers yet. You can add dishes while you wait.")
            ForEach(kitchen.waitingFor ?? [], id: \.self) { Text($0).fontWeight(.medium) }
            Button("Change my documents", action: open)
        case "suspended": Text("Your kitchen is suspended. Check your notifications.")
        default:
            Text("Your kitchen isn't live yet. Send your documents to start selling.")
            Button("Send documents", action: open)
        }
    }
}

struct SellerOrderView: View {
    @Environment(Session.self) private var session
    @State var order: Order
    @State private var allergyConfirmed = false
    @State private var pin = ""
    @State private var cancelling = false
    @State private var reason = ""
    @State private var problem: String?

    var body: some View {
        List {
            Section {
                Text(order.status == "placed" ? "Needs your answer" : order.statusText).font(.title.bold())
                if let time = order.answerTime { Text("Answer by \(time), or it is cancelled.").bold() }
                LabeledContent("For", value: order.buyerName ?? "")
                LabeledContent(order.fulfilment == "pickup" ? "Pickup" : "Delivery", value: order.time)
                if let address = order.deliveryAddress { Text(address).textSelection(.enabled) }
                if let how = order.paidInPerson { Text(order.payment == "due" ? "Collect \(pounds(order.totalPence)) \(how)" : "Paid \(how)").bold() } else if order.payment == "paid" { Text("Paid online") }
            }
            OrderItems(order: order)
            if order.status == "placed" {
                Section {
                    if let allergy = order.allergyNote { Toggle("I can safely make this for someone with: \(allergy)", isOn: $allergyConfirmed) }
                    ActionButton(title: "Accept order", problem: $problem) { try await answer(true) }.disabled(order.allergyNote != nil && !allergyConfirmed)
                    ActionButton(title: order.payment == "paid" ? "Decline and refund" : "Decline", role: .destructive, problem: $problem) { try await answer(false) }
                }
            } else if let next = order.nextStatus {
                Section {
                    if next.value == "completed" { TextField("Buyer's 4-digit PIN", text: $pin).keyboardType(.numberPad) }
                    ActionButton(title: next.label, problem: $problem) {
                        var input = ["orderId": order.id, "status": next.value]
                        if next.value == "completed" { input["pin"] = pin.trimmingCharacters(in: .whitespaces) }
                        order = try await session.call("update_order_status", input)
                    }.disabled(next.value == "completed" && pin.isEmpty)
                    Button("Cancel this order", role: .destructive) { cancelling = true }
                } footer: { if order.status == "out_for_delivery" { Text("The buyer can see your location until you mark this as delivered or leave this screen.") } }
            }
            if order.nextStatus != nil || order.status == "completed" { PackingLabel(order: order) }
        }.onPeach()
        .navigationBarTitleDisplayMode(.inline)
        .alert("Cancel this order?", isPresented: $cancelling) {
            TextField("Reason for the buyer", text: $reason)
            Button("Cancel order", role: .destructive) { Task { do { order = try await session.call("cancel_accepted_order", ["orderId": order.id, "reason": reason]) } catch { problem = error.localizedDescription } } }
            Button("Keep order", role: .cancel) {}
        } message: { Text(order.payment == "paid" ? "The buyer gets a full refund. This can't be undone." : "This can't be undone.") }
        .task(id: order.status) { if order.status == "out_for_delivery" { await shareLocation() } }
        .failure($problem)
    }
    private func answer(_ accept: Bool) async throws {
        order = try await session.call("respond_to_order", ["orderId": order.id, "accept": accept, "allergyConfirmed": allergyConfirmed])
    }
    private func shareLocation() async {
        let background = CLBackgroundActivitySession()
        defer { background.invalidate() }
        CLLocationManager().requestWhenInUseAuthorization()
        var sent = Date.distantPast
        do {
            for try await update in CLLocationUpdate.liveUpdates(.automotiveNavigation) {
                if update.authorizationDenied { problem = "Turn on location for Nearmade in Settings so the buyer can follow the delivery."; return }
                guard let place = update.location, Date.now.timeIntervalSince(sent) > 8 else { continue }
                sent = .now
                // A missed update is harmless: the next one replaces it.
                try? await session.run("share_delivery_location", ["orderId": order.id, "lat": place.coordinate.latitude, "lng": place.coordinate.longitude])
            }
        } catch {}
    }
}

struct FormSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    let title: String, save: String
    var ready = true
    let work: () async throws -> Void
    @ViewBuilder let content: () -> Content
    @State private var problem: String?
    var body: some View {
        NavigationStack {
            Form { content(); ActionButton(title: save, problem: $problem) { try await work(); dismiss() }.disabled(!ready) }.onPeach()
                .scrollDismissesKeyboard(.interactively)
                .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Close") { dismiss() } }
                .failure($problem)
        }
    }
}

func pence(_ pounds: Double) -> Int { Int((pounds * 100).rounded()) }

struct KitchenForm: View {
    @Environment(Session.self) private var session
    let kitchen: Kitchen?
    @State private var photo: Data?
    @State private var name = ""
    @State private var about = ""
    @State private var cuisine = ""
    @State private var address = ""
    @State private var postcode = ""
    @State private var days: Set<Int> = [6, 0]
    @State private var from = "11:00"
    @State private var to = "20:00"
    @State private var notice = 24
    @State private var delivers = false
    @State private var radius = 3.0
    @State private var fee = 2.5
    @State private var minimum = 0.0
    @State private var accepts: Set<String> = ["online"]
    @State private var inPersonLimit = 50.0
    @State private var invite = ""

    var body: some View {
        FormSheet(title: "Kitchen settings", save: "Save kitchen", ready: !accepts.isEmpty, work: save) {
            PhotoField(title: "Kitchen picture", current: kitchen?.photoUrl, jpeg: $photo)
            Section { TextField("Kitchen name", text: $name); TextField("Type of food", text: $cuisine); TextField("About your cooking", text: $about, axis: .vertical) }
            Section { TextField("Address", text: $address); TextField("Postcode", text: $postcode).textInputAutocapitalization(.characters) } footer: {
                Text("Buyers see only your rough area until you accept their order. Moving needs a new document check.")
            }
            Section("Opening days") {
                ForEach([1, 2, 3, 4, 5, 6, 0], id: \.self) { day in
                    Toggle(Calendar.current.standaloneWeekdaySymbols[day], isOn: Binding(get: { days.contains(day) }, set: { if $0 { days.insert(day) } else { days.remove(day) } }))
                }
                LabeledContent("From") { TextField("11:00", text: $from).multilineTextAlignment(.trailing) }
                LabeledContent("Until") { TextField("20:00", text: $to).multilineTextAlignment(.trailing) }
                Stepper("Order \(notice) hours ahead", value: $notice, in: 0...720, step: 6)
            }
            Section {
                LabeledContent("Minimum order") { money($minimum) }
                Toggle("I deliver", isOn: $delivers)
                if delivers {
                    Stepper("Within \(radius.formatted()) km", value: $radius, in: 1...30)
                    LabeledContent("Delivery fee") { money($fee) }
                }
            }
            Section {
                ForEach([("online", "Online in the app"), ("card", "Card, on your own machine"), ("cash", "Cash")], id: \.0) { way, label in
                    Toggle(label, isOn: Binding(get: { accepts.contains(way) }, set: { if $0 { accepts.insert(way) } else { accepts.remove(way) } }))
                }
                if accepts != ["online"] { LabeledContent("Largest cash or card order") { money($inPersonLimit) } }
            } header: { Text("How buyers can pay") } footer: { Text("You owe us the commission on cash and card orders. At £50 owed, buyers can only pay online until it's paid.") }
            if kitchen == nil {
                Section { TextField("Invite code from another cook", text: $invite).textInputAutocapitalization(.characters).autocorrectionDisabled() } footer: { Text("Leave it empty if you don't have one. They get 10 more orders without commission when you complete your first order.") }
            }
        }.onAppear(perform: fill)
    }
    private func money(_ value: Binding<Double>) -> some View { TextField("£", value: value, format: .currency(code: "GBP")).multilineTextAlignment(.trailing).keyboardType(.decimalPad) }
    private func fill() {
        guard let k = kitchen, name.isEmpty else { return }
        name = k.name; about = k.about; cuisine = k.cuisine; address = k.address ?? ""; postcode = k.postcode ?? ""; days = Set(k.openDays)
        from = k.openFrom; to = k.openTo; notice = k.noticeHours; delivers = k.offersDelivery; radius = max(1, k.deliveryRadiusKm)
        fee = Double(k.deliveryFeePence) / 100; minimum = Double(k.minimumOrderPence) / 100; accepts = Set(k.accepts); inPersonLimit = Double(k.payInPersonUpToPence) / 100
    }
    private func save() async throws {
        var input: [String: Any] = [
            "name": name, "about": about, "cuisine": cuisine, "address": address, "postcode": postcode, "openDays": Array(days), "openFrom": from, "openTo": to,
            "noticeHours": notice, "offersDelivery": delivers, "deliveryRadiusKm": delivers ? radius : 0, "deliveryFeePence": delivers ? pence(fee) : 0, "minimumOrderPence": pence(minimum),
            "accepts": Array(accepts), "payInPersonUpToPence": pence(inPersonLimit),
        ]
        if let photo { input["photo"] = photo.base64EncodedString() }
        if kitchen == nil, !invite.trimmingCharacters(in: .whitespaces).isEmpty { input["inviteCode"] = invite }
        try await session.run("save_kitchen", input)
    }
}

struct DocumentsForm: View {
    @Environment(Session.self) private var session
    let kitchen: Kitchen?
    @State private var registeredName = ""
    @State private var hygienePhoto: Data?
    @State private var insurancePhoto: Data?
    @State private var registration = ""
    @State private var hygiene = ""
    @State private var insurance = ""
    @State private var expires = Date.now.addingTimeInterval(180 * 86400)
    @State private var agreed = false
    var body: some View {
        FormSheet(title: "Your documents", save: "Send for checking", ready: agreed && has("hygiene", hygienePhoto) && has("insurance", insurancePhoto) && !registration.isEmpty && !hygiene.isEmpty && !insurance.isEmpty, work: {
            let day = expires.formatted(.iso8601.year().month().day())
            for (kind, photo) in [("hygiene", hygienePhoto), ("insurance", insurancePhoto)] {
                if let photo { try await session.run("save_kitchen_document", ["kind": kind, "photo": photo.base64EncodedString()]) }
            }
            try await session.run("submit_kitchen_documents", ["registeredName": registeredName, "registrationRef": registration, "hygieneCertificateRef": hygiene, "insuranceRef": insurance, "documentsExpire": day, "sellerIsResponsible": true])
        }) {
            Section { TextField("Council registration reference", text: $registration); TextField("Hygiene certificate number", text: $hygiene); TextField("Insurance policy number", text: $insurance)
                DatePicker("First one expires", selection: $expires, in: Date.now..., displayedComponents: .date)
            } footer: { Text("Register with your council at least 28 days before you start trading. It's free.") }
            Section { TextField("Name on that registration, if different", text: $registeredName) } footer: { Text("We look for this name on the Food Standards Agency's public list and show buyers the rating.") }
            PhotoField(title: sent("hygiene") ? "Hygiene certificate (already sent)" : "Hygiene certificate", current: nil, jpeg: $hygienePhoto, polish: false)
            PhotoField(title: sent("insurance") ? "Insurance (already sent)" : "Insurance", current: nil, jpeg: $insurancePhoto, polish: false)
            Text("Only you and our staff can use these photos.").font(.footnote).foregroundStyle(.secondary)
            Toggle("I run this food business. I'm registered with my council and insured. I'm responsible for food safety and for my allergen answers.", isOn: $agreed)
        }.onAppear { if registeredName.isEmpty { registeredName = kitchen?.registeredName ?? "" } }
    }
    private func sent(_ kind: String) -> Bool { kitchen?.documents?.contains(kind) == true }
    private func has(_ kind: String, _ photo: Data?) -> Bool { photo != nil || sent(kind) }
}

struct DishForm: View {
    @Environment(Session.self) private var session
    let dish: Dish?
    var duplicate = false
    @State private var photo: Data?
    @State private var notes = ""
    @FocusState private var typing: Bool
    @State private var type = FoodType.meals
    @State private var diets: Set<String> = []
    @State private var listing: Listing?
    @State private var common: [Listing] = []
    @State private var listingChecked = false
    @State private var problem: String?
    @State private var name = ""
    @State private var about = ""
    @State private var ingredients = ""
    @State private var detail = ""
    @State private var price = 8.0
    @State private var portions = 10
    @State private var noneConfirmed = false
    @State private var answers: [String: String] = [:]

    private var unanswered: Int { Allergens.names.count { answers[$0] == nil } }
    private var allClear: Bool { unanswered == 0 && answers.values.allSatisfy { $0 == "does_not_contain" } }

    var body: some View {
        FormSheet(title: duplicate ? "Duplicate dish" : dish == nil ? "Add a dish" : "Edit dish", save: "Save dish", ready: unanswered == 0 && (!allClear || noneConfirmed) && (listing == nil || listingChecked), work: save) {
            if duplicate { Text("Check the recipe, add a new photo and answer all 14 allergens for this dish.") }
            PhotoField(title: "Dish photo", current: duplicate ? nil : dish?.photoUrl, jpeg: $photo)
            Section {
                TextField("What it is, price, how many", text: $notes, axis: .vertical).focused($typing)
                ActionButton(title: "Write the listing for me", problem: $problem, work: write).disabled(photo == nil && notes.trimmingCharacters(in: .whitespaces).isEmpty)
            } header: { Text("Quick start") } footer: { Text("Your photo and words go to Claude, an AI service, which drafts the form below. You check it, and you answer the allergens.") }
            let matches = common.matching(name)
            Section {
                TextField("Dish name", text: $name)
                ForEach(matches, id: \.name) { match in Button(match.name, systemImage: "text.badge.plus") { fill(match) }.accessibilityHint("Fills in the form with its usual ingredients") }
            } footer: { if !matches.isEmpty { Text("Tap one to fill in the form with its usual ingredients. You then correct them and answer the allergens.") } }
            Section { TextField("Description", text: $about, axis: .vertical)
                LabeledContent("Price") { TextField("£", value: $price, format: .currency(code: "GBP")).multilineTextAlignment(.trailing).keyboardType(.decimalPad) }
                Stepper("\(portions) portions a day", value: $portions, in: 1...1000)
                TextField("All ingredients", text: $ingredients, axis: .vertical)
                Picker("Food type", selection: $type) { ForEach(FoodType.allCases) { Text($0.label).tag($0) } }
            }
            if let listing {
                Section("Check the draft") {
                    ForEach(listing.questions, id: \.self) { Text($0) }
                    Toggle("The ingredients above are complete and correct", isOn: $listingChecked)
                }
            }
            Section {
                ForEach(Diet.names, id: \.self) { diet in
                    Toggle(diet.capitalized, isOn: Binding(get: { diets.contains(diet) }, set: { if $0 { diets.insert(diet) } else { diets.remove(diet) } }))
                }
            } header: { Text("Suitable for") } footer: { Text("Buyers filter by these. Only choose what you can stand behind.") }
            Section {
                ForEach(Allergens.names, id: \.self) { allergen in
                    Picker(selection: Binding(get: { answers[allergen] }, set: { answers[allergen] = $0 })) {
                        Text("Choose").tag(String?.none)
                        Text("Contains").tag(String?.some("contains")); Text("May contain").tag(String?.some("may_contain")); Text("Does not contain").tag(String?.some("does_not_contain"))
                    } label: {
                        Text(allergen.capitalized)
                        if let hint = listing?.allergensToCheck.first(where: { $0.allergen == allergen }) { Text("Check: \(hint.reason)") }
                    }
                }
                TextField("Which cereals or nuts?", text: $detail)
                if allClear { Toggle("I've checked: this dish has none of the 14 allergens", isOn: $noneConfirmed) }
            } header: { Text("Allergens") } footer: { Text(unanswered > 0 ? "\(unanswered) still to answer." : "Name each cereal and nut, for example wheat or almond.") }
        }.onAppear {
            guard let dish, name.isEmpty else { return }
            name = duplicate ? dish.name + " (copy)" : dish.name; about = dish.description; ingredients = dish.ingredients; detail = duplicate ? "" : dish.allergenDetail
            price = Double(dish.pricePence) / 100; portions = dish.portionsPerDay; answers = duplicate ? [:] : dish.allergens
            type = FoodType(rawValue: dish.category) ?? .meals; diets = Set(dish.diets)
        }
        .failure($problem)
        // Only a shortcut, so the form works without it.
        .task { if dish == nil, let list: ListingList = try? await session.call("list_common_dishes") { common = list.dishes } }
        // A changed recipe makes the old allergen answers unreliable, so they are cleared.
        .onChange(of: ingredients) { old, _ in if !old.isEmpty { answers = [:]; noneConfirmed = false } }
    }
    private func write() async throws {
        typing = false
        var input: [String: Any] = [:]
        let words = notes.trimmingCharacters(in: .whitespaces)
        if !words.isEmpty { input["notes"] = words }
        if let photo { input["photo"] = photo.base64EncodedString() }
        fill(try await session.call("draft_dish", input))
    }
    private func fill(_ made: Listing) {
        name = made.name; about = made.description; ingredients = made.ingredients
        type = FoodType(rawValue: made.category) ?? type; diets = Set(made.diets)
        if let value = made.pricePence { price = Double(value) / 100 }
        if let value = made.portionsPerDay { portions = value }
        answers = [:]; noneConfirmed = false; listingChecked = false; listing = made
    }
    private func save() async throws {
        var input: [String: Any] = ["name": name, "description": about, "pricePence": pence(price), "ingredients": ingredients, "allergens": answers,
                                    "allergenDetail": detail, "noAllergensConfirmed": noneConfirmed, "portionsPerDay": portions, "category": type.rawValue, "diets": Array(diets)]
        if let photo { input["photo"] = photo.base64EncodedString() }
        if let dish, !duplicate { input["dishId"] = dish.id }
        try await session.run("save_dish", input)
    }
}
