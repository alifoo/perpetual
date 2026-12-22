#import <UIKit/UIKit.h>
#include "bindings/bindings.h"

/// Where a finger or a pencil really goes. A page is told whole points only, which turns small
/// letters into staircases. This watches the same touches, takes none of them, and keeps the last
/// strokes for the page to ask for (ink_touches, in lib.rs).
@interface PerpetualTouches : UIGestureRecognizer
+ (void)watch:(UIView *)view;
+ (NSString *)strokes;
@end

@implementation PerpetualTouches

/// The strokes that ended, the newest last: x, y and milliseconds of each point, one after the other.
static NSMutableArray<NSArray<NSNumber *> *> *ended;
/// Those still going on, by touch.
static NSMapTable<UITouch *, NSMutableArray<NSNumber *> *> *going;
static const NSUInteger KEPT = 12;
/// The page, whose corner the points are counted from.
static __weak UIView *page;

+ (void)watch:(UIView *)view {
  ended = [NSMutableArray new];
  going = [NSMapTable strongToStrongObjectsMapTable];
  PerpetualTouches *watcher = [[PerpetualTouches alloc] initWithTarget:nil action:nil];
  watcher.cancelsTouchesInView = NO;
  watcher.delaysTouchesBegan = NO;
  watcher.delaysTouchesEnded = NO;
  // On the view around the page: the page stops every gesture on itself or inside it as soon as it
  // keeps a touch, and writing keeps them all.
  page = view;
  [view.superview ?: view addGestureRecognizer:watcher];
}

+ (NSString *)strokes {
  __block NSData *json;
  void (^take)(void) = ^{ json = [NSJSONSerialization dataWithJSONObject:ended ?: @[] options:0 error:nil]; };
  if (NSThread.isMainThread) take();
  else dispatch_sync(dispatch_get_main_queue(), take);
  return [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
}

- (void)add:(NSSet<UITouch *> *)touches event:(UIEvent *)event {
  for (UITouch *touch in touches) {
    NSMutableArray<NSNumber *> *stroke = [going objectForKey:touch];
    // More than one point may have been felt since the last time the screen was drawn.
    for (UITouch *t in [event coalescedTouchesForTouch:touch] ?: @[ touch ]) {
      CGPoint p = [t preciseLocationInView:page];
      [stroke addObjectsFromArray:@[ @(p.x), @(p.y), @(t.timestamp * 1000) ]];
    }
  }
}

- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  for (UITouch *touch in touches) [going setObject:[NSMutableArray new] forKey:touch];
  [self add:touches event:event];
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  [self add:touches event:event];
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  [self add:touches event:event];
  for (UITouch *touch in touches) {
    NSArray *stroke = [going objectForKey:touch];
    if (stroke) [ended addObject:stroke];
    NSLog(@"touches: a stroke of %lu points, on %@", (unsigned long)stroke.count / 3, self.view.class);
    [going removeObjectForKey:touch];
  }
  while (ended.count > KEPT) [ended removeObjectAtIndex:0];
  if (!going.count) self.state = UIGestureRecognizerStateFailed;
}

- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
  for (UITouch *touch in touches) [going removeObjectForKey:touch];
  if (!going.count) self.state = UIGestureRecognizerStateFailed;
}

- (void)reset {
  [super reset];
  if (going.count) NSLog(@"touches: stopped with %lu going on", (unsigned long)going.count);
  [going removeAllObjects];
}

- (BOOL)canPreventGestureRecognizer:(UIGestureRecognizer *)other {
  return NO;
}

- (BOOL)canBePreventedByGestureRecognizer:(UIGestureRecognizer *)other {
  return NO;
}

@end

int main(int argc, char * argv[]) {
	ffi::start_app();
	return 0;
}
