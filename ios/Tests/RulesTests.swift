import Foundation
import SwiftUI
import Testing
@testable import Nearmade

struct RulesTests {
    @Test func readyPickupExcludesDeliveryAndScheduledDates() {
        var filter = FoodFilter()
        filter.select(.delivery)
        filter.choose(.now)
        #expect(filter.method == .delivery && filter.day != nil)
        filter.select(.ready)
        #expect(filter.method == .ready && filter.day == nil)
        filter.choose(.now)
        #expect(filter.method == .any && filter.day != nil)
        filter.select(.ready)
        filter.select(.delivery)
        #expect(filter.method == .delivery && filter.day == nil)
    }

    @Test func dishSuggestionsMatchEveryWordAndStopWhenTheNameIsComplete() {
        let common = ["Chicken biryani", "Chicken curry", "Vegetable biryani"].map { Listing(name: $0, description: "", ingredients: "", category: "meals", diets: [], pricePence: nil, portionsPerDay: nil, allergensToCheck: [], questions: []) }
        #expect(common.matching("Biry").map(\.name) == ["Chicken biryani", "Vegetable biryani"])
        #expect(common.matching("biryani chick ").map(\.name) == ["Chicken biryani"])
        #expect((common.matching("c") + common.matching("chicken curry") + common.matching("pizza")).isEmpty)
    }

    @Test func stampCardSaysWhatTheBuyerHas() {
        #expect(StampCard(needed: 5, percent: 10, stamps: nil).progress == "5 completed orders earn 10% off the next one.")
        #expect(StampCard(needed: 5, percent: 10, stamps: 2).progress == "2 of 5 stamps. A full card takes 10% off your next order.")
        #expect(StampCard(needed: 5, percent: 10, stamps: 6).progress == "Your stamp card is full: 10% off your next order.")
        #expect(Offer(label: "20% off", lastDay: "2027-01-05").until == "until 5 January")
    }

    @Test func deviceTokenUsesServerPrefixAndLeadingZeros() {
        #expect(Session.deviceToken(Data([0, 15, 255, 16])) == "apns:000fff10")
    }

    @Test func kitchenDatesFollowBritishSummerTime() throws {
        let now = try Date("2027-03-28T00:30:00Z", strategy: .iso8601)
        let tomorrow = UKDay.start(1, from: now)
        #expect(tomorrow.timeIntervalSince(UKDay.start(0, from: now)) == 23 * 3600)
        #expect(UKDay.key(tomorrow) == "2027-03-29")
    }

    @Test func todaysWorkSeparatesUnansweredOrdersAndPackedPortions() throws {
        let now = try Date("2027-07-01T23:30:00Z", strategy: .iso8601)
        func order(_ id: String, _ status: String, _ due: String = "2027-07-02T09:00:00.000Z", answer: String? = nil) -> Order {
            let item = Order.Item(dishId: "cake", name: "Cake", quantity: 2, pricePence: 100, allergens: [:], allergenDetail: "")
            return Order(id: id, kitchenId: "k", kitchenName: "", status: status, payment: "paid", payWith: "online", pin: nil, fulfilment: "pickup", dueAt: due, items: [item], subtotalPence: 200, deliveryFeePence: 0, totalPence: 200, buyerName: nil, deliveryAddress: nil, reviewed: false, kitchenPhotoUrl: nil, answerBy: answer, collectFrom: nil)
        }
        let work = KitchenWork([
            order("a", "accepted"), order("b", "cooking"), order("c", "ready"), order("d", "out_for_delivery"),
            order("e", "completed"), order("f", "cancelled"), order("g", "accepted", "2027-07-02T23:30:00.000Z"),
            order("h", "placed", answer: "2027-07-02T08:00:00.000Z"), order("i", "placed", answer: "2027-07-02T07:00:00.000Z")
        ], now: now)
        #expect(work.waiting.map(\.id) == ["i", "h"])
        #expect(work.today.map(\.id) == ["a", "b", "c", "d"])
        #expect(work.other.map(\.id) == ["g"])
        #expect(work.packing.map(\.id) == ["a", "b", "c"])
        #expect(work.portions.map(\.count) == [4])
        #expect(work.week(from: now).map(\.portions) == [8, 2, 0, 0, 0, 0, 0])
        var labelled = order("test", "ready")
        labelled.buyerName = "Private name"
        labelled.allergyNote = "Private note"
        labelled.items[0].allergens = ["milk": "contains", "nuts": "may_contain"]
        #expect(labelled.packingLabel.contains("2 × Cake"))
        #expect(labelled.packingLabel.contains("Contains milk.") && labelled.packingLabel.contains("May contain nuts."))
        #expect(!labelled.packingLabel.contains("Private"))
    }

    @Test func coloursResolveOffTheMainThread() async {
        await Task.detached { _ = UIColor(Color.adaptive(0x0B5D8A, 0x6BB8E0)).resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark)) }.value
    }

    @Test func unansweredAllergensNeverReadAsFree() {
        #expect(Allergens.summary([:], detail: "").hasPrefix("Not known: celery"))
        var answers = Dictionary(uniqueKeysWithValues: Allergens.names.map { ($0, "does_not_contain") })
        #expect(Allergens.summary(answers, detail: "") == "Seller lists none of the 14 allergens.")
        answers["mustard"] = "may_contain"
        #expect(Allergens.summary(answers, detail: "") == "May contain mustard.")
        answers["mustard"] = "does_not_contain"
        answers["milk"] = "contains"; answers["nuts"] = "may_contain"
        #expect(Allergens.summary(answers, detail: "Almond") == "Contains milk. May contain nuts. Almond")
    }

    @Test func improvedPhotosKeepTheirShapeAndDropTheirLocation() async throws {
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 2000, height: 1000)).image { UIColor.brown.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 2000, height: 1000)) }
        let tagged = NSMutableData()
        let writer = CGImageDestinationCreateWithData(tagged, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(writer, picture.cgImage!, [kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 51.5]] as CFDictionary)
        CGImageDestinationFinalize(writer)
        let made = try await PhotoPolish.versions(of: tagged as Data)
        for data in [made.plain, made.better] {
            let source = CGImageSourceCreateWithData(data as CFData, nil)!
            let details = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any]
            #expect(details[kCGImagePropertyPixelWidth] as? Int == 1280 && details[kCGImagePropertyPixelHeight] as? Int == 640)
            #expect(details[kCGImagePropertyGPSDictionary] == nil)
        }
        await #expect(throws: ApiError.self) { try await PhotoPolish.versions(of: Data("not a photo".utf8)) }
    }

    @Test func amountsReadTheWaySellersBuyThem() {
        #expect([measured(5000, "g"), measured(999.5, "g"), measured(1250, "ml"), measured(12, "each")] == ["5 kg", "999.5 g", "1.25 litres", "12"])
    }

    @Test func onlyCurrentSuccessfulQuotesCanBeUsed() {
        let request = QuoteRequest(kitchenId: "a", counts: ["cake": 2], delivery: false, dueAt: "2027-05-01T12:00:00Z", code: nil, token: nil, revision: 0)
        let price = Price(subtotalPence: 600, deliveryFeePence: 0, discountPence: 100, discountLabel: nil, codeNote: nil, totalPence: 500)
        let quote = BasketQuote(request: request, result: .success(price))
        #expect(quote.price(for: request)?.totalPence == 500)
        #expect(BasketQuote(request: request, result: .failure(ApiError(message: "Try again"))).price(for: request) == nil)
        var changed = request
        changed.code = "CAKE"
        #expect(quote.price(for: changed) == nil)
        #expect(changed.input["code"] as? String == "CAKE")
        changed = request; changed.dueAt = "2027-05-02T12:00:00Z"
        #expect(quote.price(for: changed) == nil)
        #expect(changed.input["dueAt"] as? String == changed.dueAt)
        changed = request; changed.counts["cake"] = 3
        #expect(quote.price(for: changed) == nil)
        changed = request; changed.delivery = true
        #expect(quote.price(for: changed) == nil)
        #expect(changed.input["fulfilment"] as? String == "delivery" && changed.input["deliveryAddress"] == nil)
        changed = request; changed.token = "new buyer"
        #expect(quote.price(for: changed) == nil)
        changed = request; changed.revision += 1
        #expect(quote.price(for: changed) == nil)
    }

    @Test func basketAddsUpAndFollowsTheMenu() {
        func dish(_ id: String, _ price: Int) -> Dish { Dish(id: id, name: id, description: "", pricePence: price, ingredients: "", allergens: [:], allergenDetail: "", portionsPerDay: 10, active: true, photoUrl: nil, smallPhotoUrl: nil, category: "meals", diets: []) }
        func kitchen(_ id: String, _ dishes: [Dish]) -> Kitchen {
            Kitchen(id: id, name: "", about: "", cuisine: "", area: "", approximateLocation: Point(lat: 0, lng: 0), distanceKm: nil, openDays: [6], openFrom: "11:00", openTo: "20:00", noticeHours: 24,
                    offersDelivery: false, deliveryRadiusKm: 0, deliveryFeePence: 0, minimumOrderPence: 0, accepts: ["online"], payInPersonUpToPence: 0, documentsProvided: true, rating: nil, reviewCount: 0, following: false, dishes: dishes, reviews: nil, photoUrl: nil, smallPhotoUrl: nil)
        }
        let basket = Basket(saved: nil), first = kitchen("k", [dish("a", 500), dish("b", 300)])
        basket.set("a", 2, from: first); basket.set("b", 1, from: first)
        #expect(basket.size == 3 && basket.subtotalPence == 1300 && basket.takes(dish("b", 300), from: "k") && !basket.takes(dish("b", 300), from: "other"))
        basket.update(kitchen("k", [dish("a", 600)]))
        #expect(basket.subtotalPence == 1200)
        #expect(Basket().size == 2)
        basket.set("c", 1, from: kitchen("other", [dish("c", 100)]))
        #expect(basket.counts == ["c": 1])
        func item(_ id: String) -> Order.Item { .init(dishId: id, name: id, quantity: 2, pricePence: 100, allergens: [:], allergenDetail: "") }
        let old = Order(id: "o", kitchenId: "k", kitchenName: "", status: "completed", payment: "paid", payWith: "cash", pin: nil, fulfilment: "pickup", dueAt: "", items: [item("a"), item("gone")], subtotalPence: 0, deliveryFeePence: 0, totalPence: 0, buyerName: nil, deliveryAddress: nil, reviewed: true, kitchenPhotoUrl: nil, answerBy: nil, collectFrom: nil)
        #expect(first.again(old) == ["a": 2])
        var early = dish("x", 100), late = dish("y", 100)
        early.bag = Bag(from: "2027-07-01T16:00:00.000Z", until: "2027-07-01T18:00:00.000Z", usualPence: 300, left: 2)
        late.bag = Bag(from: "2027-07-01T17:00:00.000Z", until: "2027-07-01T19:00:00.000Z", usualPence: 300, left: 2)
        #expect(!basket.takes(early, from: "other"))
        basket.clear()
        #expect(Basket().isEmpty)
        basket.set("x", 1, from: kitchen("k", [early, late])); basket.set("y", 1, from: kitchen("k", [early, late]))
        #expect(basket.collect?.times == "18:00 to 19:00")
        var busy = kitchen("k", [early, late])
        busy.paused = true
        basket.update(busy)
        #expect(!basket.preordersPaused)
        basket.clear()
        var advance = first
        advance.paused = true
        basket.set("a", 1, from: advance)
        #expect(basket.preordersPaused)
        advance.photoUrl = URL(string: "https://example.org/banner")
        advance.dishes[0].smallPhotoUrl = URL(string: "https://example.org/dish-small")
        #expect(advance.bannerUrl == advance.dishes[0].smallPhotoUrl)
        advance.smallPhotoUrl = URL(string: "https://example.org/banner-small")
        #expect(advance.bannerUrl == advance.smallPhotoUrl)
        basket.clear()
    }

    @Test func firstSlotRespectsNoticeAndOpeningDays() throws {
        let kitchen = Kitchen(id: "k", name: "", about: "", cuisine: "", area: "", approximateLocation: Point(lat: 0, lng: 0), distanceKm: nil, openDays: [6], openFrom: "11:00", openTo: "20:00", noticeHours: 24,
                              offersDelivery: false, deliveryRadiusKm: 0, deliveryFeePence: 0, minimumOrderPence: 0, accepts: ["online"], payInPersonUpToPence: 0, documentsProvided: true, rating: nil, reviewCount: 0, following: false, dishes: [], reviews: nil, photoUrl: nil, smallPhotoUrl: nil)
        let monday = try Date("2027-01-04T10:00:00Z", strategy: .iso8601)
        #expect(kitchen.firstSlot(after: monday) == (try Date("2027-01-09T11:00:00Z", strategy: .iso8601)))
        let nextSaturday = try Date("2027-01-16T18:00:00Z", strategy: .iso8601)
        #expect(kitchen.firstSlot(after: monday, preferredDay: nextSaturday) == (try Date("2027-01-16T11:00:00Z", strategy: .iso8601)))
        let fridayNight = try Date("2027-01-08T21:00:00Z", strategy: .iso8601)
        #expect(kitchen.firstSlot(after: fridayNight) == (try Date("2027-01-16T11:00:00Z", strategy: .iso8601)))
    }

    @Test func locationIsRoundedBeforeItLeavesThePhone() {
        let place = Here.rounded(51.58431, -0.02162)
        #expect(place.lat == 51.58 && place.lng == -0.02)
    }
}
